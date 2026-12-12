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


def _finalise(cluster: list[Candidate]) -> Sighting:
    cover = _cover(cluster)
    # best_similarity stays the strongest match in the stay, which is not
    # necessarily the cover's own score: the card's "93% match" answers how sure
    # we are it is them, while the picture beside it answers what they looked
    # like. Conflating the two would quietly lower every match percentage.
    best_similarity = max(c.similarity for c in cluster)
    return Sighting(
        sighting_id=uuid.uuid4(),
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
        sighting_id=uuid.uuid4(),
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
