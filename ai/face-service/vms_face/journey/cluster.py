"""Collapse candidates into sightings.

Two raw detections of the same person on the same camera within
CLUSTER_WINDOW_SEC of each other are the same visit. Each cluster inherits the
highest-similarity candidate's snapshot as the cover and spans
min(occurred_at)..max(occurred_at). Ported from person-tracker."""
from __future__ import annotations

import datetime as dt
import uuid

from vms_face.config import settings
from vms_face.journey.contracts import Block, Candidate, Sighting

# person-tracker used a dedicated CLUSTER_WINDOW_SEC; reuse the reid same-camera
# dedup window as a sensible default when the journey-specific setting is absent.
_DEFAULT_CLUSTER_WINDOW_SEC = getattr(settings, "journey_cluster_window_sec", 30)
_DEFAULT_BREAK_GAP_SEC = getattr(settings, "journey_block_break_gap_sec", 60)


def collapse(candidates: list[Candidate], *, window_sec: int | None = None) -> list[Sighting]:
    out = [_finalise(cluster) for cluster in _clusters(candidates, window_sec)]
    # Chronological across cameras so the stitched video plays in time order.
    out.sort(key=lambda s: s.started_at)
    return out


def _cover(cluster: list[Candidate]) -> Candidate:
    """The record whose crop represents the stay.

    Ranked by quality x similarity, not similarity alone. The strongest match in
    a stay is frequently a small or motion-blurred face that embedded well: it
    is the right answer to "is this them?" and the wrong picture to show an
    operator who has to recognise them by eye.

    When nothing in the cluster carries a quality score (records written before
    it was indexed) this falls back to similarity alone, so old data keeps
    exactly the cover it had. Mixed clusters rank an unscored record as 0 —
    a known-good crop beats one we know nothing about — and similarity breaks
    ties so the choice is deterministic.
    """
    if any(c.quality_score is not None for c in cluster):
        return max(cluster, key=lambda c: ((c.quality_score or 0.0) * c.similarity, c.similarity))
    return max(cluster, key=lambda c: c.similarity)


def _opening_record(cluster: list[Candidate]) -> Candidate:
    """The earliest record of the stay — the one whose occurred_at IS the stay's
    started_at. Its saved_at is the one to carry, so a card showing "captured
    14:02 - appeared 14:06" is describing one record, not pairing one record's
    capture time with another's save time."""
    return min(cluster, key=lambda c: c.occurred_at)


# A fixed namespace, so the id of a stay is the same in every process, on
# every machine and after every restart. Written out rather than generated,
# because a namespace that changed would make every id change with it.
_STAY_NAMESPACE = uuid.UUID("4f2d9ad1-6a1e-5c47-9f3b-0d7c8e5a1b62")


def _stay_id(cluster: list[Candidate]) -> uuid.UUID:
    """The id of a stay, derived from the stay rather than invented for it.

    This used to be uuid4(), and the live view is what made that a defect: the
    page re-searches every few seconds, so the same four-minute visit came back
    with a new id on every poll. React keys off the id, so every circle in the
    timeline was torn down and rebuilt three times a minute -- the snapshot
    reloaded, any image that had failed retried, the zoom closed -- and nothing
    the operator was looking at survived a poll. It also meant a stay could not
    be referred to: an id in a link, a note or a case was already stale.

    Derived from the OPENING record, not the cover and not the span. A live
    stay grows: its last record, its duration and its best-matching crop all
    change while the person is still standing there, and an id built from any
    of those would change with them -- which is the bug, not a smaller version
    of it. The earliest record of a stay is the one fact about it that cannot
    change while the stay continues.

    Two searches that find the same visit therefore agree on its id, which is
    the point. A stay whose opening record has aged out of the look-back window
    gets a new id, correctly: what is left is a different stay, starting
    somewhere in the middle of the old one.
    """
    opening = _opening_record(cluster)
    return uuid.uuid5(_STAY_NAMESPACE, f"{opening.camera_id}:{opening.appearance_id}")


def _finalise(cluster: list[Candidate]) -> Sighting:
    cover = _cover(cluster)
    # best_similarity stays the strongest match in the stay, which is not
    # necessarily the cover's own score: the card's "93% match" answers how sure
    # we are it is them, while the picture beside it answers what they looked
    # like. Conflating the two would quietly lower every match percentage.
    best_similarity = max(c.similarity for c in cluster)
    return Sighting(
        sighting_id=_stay_id(cluster),
        camera_id=cover.camera_id,
        camera_code=cover.camera_code,
        camera_name=cover.camera_name,
        started_at=min(c.occurred_at for c in cluster),
        ended_at=max(c.occurred_at for c in cluster),
        saved_at=_opening_record(cluster).saved_at,
        best_snapshot_uri=cover.snapshot_uri,
        best_similarity=best_similarity,
        candidate_count=len(cluster),
        location=None,  # filled by geo.attach_locations() when rendering the map (P1d)
    )


def _clusters(candidates: list[Candidate], window_sec: int | None) -> list[list[Candidate]]:
    """The grouping itself, without finalising — so blocks and sightings cannot
    drift apart. collapse() and collapse_blocks() both read this."""
    if not candidates:
        return []
    window = dt.timedelta(seconds=window_sec or _DEFAULT_CLUSTER_WINDOW_SEC)

    by_camera: dict[uuid.UUID, list[Candidate]] = {}
    for c in candidates:
        by_camera.setdefault(c.camera_id, []).append(c)

    out: list[list[Candidate]] = []
    for _camera_id, items in by_camera.items():
        items.sort(key=lambda c: c.occurred_at)
        cluster: list[Candidate] = []
        for c in items:
            # Track-aware linking: detections sharing a track_id are the SAME
            # continuous visit, so merge them even if the gap exceeds the window
            # (a person lingering still emits one track). Otherwise fall back to
            # the time-window rule. We do NOT split on track-id *change* — trackers
            # churn IDs through occlusions, and splitting on every churn fragments
            # one real visit into dozens of stops.
            prev = cluster[-1] if cluster else None
            same_track = (
                prev is not None
                and c.track_id is not None
                and prev.track_id is not None
                and c.track_id == prev.track_id
            )
            within_window = prev is not None and (c.occurred_at - prev.occurred_at) <= window
            if cluster and (same_track or within_window):
                cluster.append(c)
            else:
                if cluster:
                    out.append(cluster)
                cluster = [c]
        if cluster:
            out.append(cluster)
    return out


def count_breaks(cluster: list[Candidate], *, break_gap_sec: int | None = None) -> int:
    """Gaps inside one stay wider than the break gap.

    Counts gaps between consecutive records, so N breaks means N quiet stretches
    inside the stay — not N+1 and not the number of records. Mirrors the
    browser's countBreaks() so a server-grouped block and a browser-grouped one
    report the same number.
    """
    gap = dt.timedelta(seconds=break_gap_sec if break_gap_sec is not None else _DEFAULT_BREAK_GAP_SEC)
    times = sorted(c.occurred_at for c in cluster)
    return sum(1 for a, b in zip(times, times[1:]) if (b - a) > gap)


def collapse_blocks_with_members(
    candidates: list[Candidate],
    *,
    window_sec: int | None = None,
    break_gap_sec: int | None = None,
) -> list[tuple[Block, list[Candidate]]]:
    """Blocks paired with the candidates each was built from, chronological.

    A caller returning one page of blocks needs exactly those blocks' records.
    Re-deriving them by testing every candidate against every block's time span
    is quadratic — at a full day's hits that is tens of millions of comparisons
    for an answer the grouping already knew."""
    pairs = [
        (_finalise_block(cluster, break_gap_sec=break_gap_sec), cluster)
        for cluster in _clusters(candidates, window_sec)
    ]
    pairs.sort(key=lambda p: p[0].started_at)
    return pairs


def collapse_blocks(
    candidates: list[Candidate],
    *,
    window_sec: int | None = None,
    break_gap_sec: int | None = None,
) -> list[Block]:
    """Group candidates into blocks: a Sighting plus its first/last frame and
    its break count. Same grouping rule as collapse(); more per block."""
    return [
        b for b, _ in collapse_blocks_with_members(
            candidates, window_sec=window_sec, break_gap_sec=break_gap_sec
        )
    ]


def _finalise_block(cluster: list[Candidate], *, break_gap_sec: int | None) -> Block:
    in_time = sorted(cluster, key=lambda c: c.occurred_at)
    cover = _cover(cluster)
    return Block(
        sighting_id=_stay_id(cluster),
        camera_id=cover.camera_id,
        camera_code=cover.camera_code,
        camera_name=cover.camera_name,
        started_at=in_time[0].occurred_at,
        ended_at=in_time[-1].occurred_at,
        saved_at=in_time[0].saved_at,
        best_snapshot_uri=cover.snapshot_uri,
        first_snapshot_uri=in_time[0].snapshot_uri,
        last_snapshot_uri=in_time[-1].snapshot_uri,
        best_similarity=max(c.similarity for c in cluster),
        candidate_count=len(cluster),
        breaks=count_breaks(cluster, break_gap_sec=break_gap_sec),
        location=None,  # filled by geo.attach_locations() when rendering the map
    )


def thin_by_time(
    groups: list[list[Candidate]], *, budget: int
) -> tuple[list[Candidate], bool]:
    """Pick at most `budget` records out of grouped candidates, spread across the
    time each group covers.

    This bounds what travels to the browser. The obvious trim — take the
    highest-scoring `budget` records — is wrong, and wrong in a way that reads as
    a fact: similarity peaks when someone looks straight at the lens, so the best
    scores bunch into the one or two minutes they faced the camera. A 17-minute
    stay then arrives as records from its first 90 seconds only, and the drawer's
    filmstrip says "seen at the start" of a stay they were present for
    throughout. Sampling by time cannot say that: a slice is only empty if it
    held no record.

    Per group: always keep the first and last record — they are the evidence of
    when the stay began and ended, and dropping either would let the raw list
    disagree with the block's own started_at/ended_at. Between them, cut the
    group's span into even slices and keep the single best-scoring record of
    each, so time decides *when* a frame is kept and score decides *which*.

    Budget is shared by span rather than by record count: a long stay with sparse
    records needs more slices than a short dense one, and sharing by count would
    hand most of the budget to whichever camera fired fastest.

    Returns (records, trimmed). `trimmed` is true when anything was dropped, so
    the page can say the raw list is partial instead of implying it is whole.
    Blocks are never thinned — only the records behind them.
    """
    groups = [g for g in groups if g]
    if not groups:
        return [], False

    total = sum(len(g) for g in groups)
    if budget <= 0 or total <= budget:
        out = [c for g in groups for c in g]
        out.sort(key=lambda c: c.similarity, reverse=True)
        return out, False

    ordered = [sorted(g, key=lambda c: c.occurred_at) for g in groups]

    # Two per group is the floor: first and last. If the budget cannot even
    # cover that, every group still contributes its edges — a group silently
    # absent from the raw list is worse than a list over budget, because the
    # drawer for that stay would open on nothing. So `budget` is a target, not a
    # ceiling: the true bound is 2 x the blocks on the page, which at the
    # maximum page size of 1000 is ~2000 records (~1.1 MB) and still an order of
    # magnitude inside the gateway's limit.
    spans = [
        max((g[-1].occurred_at - g[0].occurred_at).total_seconds(), 0.0) for g in ordered
    ]
    span_total = sum(spans)
    spare = max(budget - 2 * len(ordered), 0)

    kept: list[Candidate] = []
    for group, span in zip(ordered, spans):
        share = int(spare * (span / span_total)) if span_total > 0 else spare // len(ordered)
        slices = max(share, 1)
        kept.extend(_best_per_slice(group, slices=slices))

    kept.sort(key=lambda c: c.similarity, reverse=True)
    # Measured, not assumed. A page of many short stays can keep everything even
    # on a small budget (each stay only had its two edges to give), and saying
    # "500 of 900" when all 900 are present would send the UI to print a
    # shortfall that is not there.
    return kept, len(kept) < total


def _best_per_slice(group: list[Candidate], *, slices: int) -> list[Candidate]:
    """The first record, the last record, and the best-scoring record of each
    even slice of `group`'s span. `group` must already be in time order."""
    if len(group) <= 2:
        return list(group)

    start = group[0].occurred_at
    span = (group[-1].occurred_at - start).total_seconds()
    if span <= 0:
        return [group[0], group[-1]]

    width = span / slices
    best: dict[int, Candidate] = {}
    for c in group:
        idx = min(int((c.occurred_at - start).total_seconds() / width), slices - 1)
        held = best.get(idx)
        if held is None or c.similarity > held.similarity:
            best[idx] = c

    # Keyed by appearance_id so the edges cannot be duplicated by a slice that
    # already picked them.
    picked: dict[uuid.UUID, Candidate] = {group[0].appearance_id: group[0]}
    for c in best.values():
        picked[c.appearance_id] = c
    picked[group[-1].appearance_id] = group[-1]
    return list(picked.values())
