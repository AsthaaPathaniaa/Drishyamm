"""Cross-camera appearance search against Qdrant `vms_appearance`.

Wraps the shared QdrantStore so the route layer stays infra-free. Unlike the
former person-tracker (which post-filtered time in Python because it only had
the ISO string), vms_appearance carries an indexed `occurred_at_ts` integer, so
the time window is a real Qdrant range filter — far cheaper at scale.

Appearance payload (written by services/face_matcher.append_appearance):
    camera_id, event_id, occurred_at (ISO), occurred_at_ts (epoch s),
    person_id?, track_id?, + optional extras (snapshot_uri when present).
"""
from __future__ import annotations

import datetime as dt
import uuid
from collections.abc import Callable

from qdrant_client.http.models import FieldCondition, MatchAny, Range

from vms_face.infra.qdrant import QdrantStore


async def query_appearance(
    appearance: QdrantStore,
    *,
    tenant_id: uuid.UUID,
    embedding: list[float],
    window_start: dt.datetime,
    window_end: dt.datetime,
    min_similarity: float,
    camera_ids: list[uuid.UUID] | None,
    top_k: int,
    offset: int = 0,
) -> list[dict]:
    """Cosine ANN over vms_appearance, filtered by tenant (in QdrantStore),
    time window, and optional camera subset. Returns candidate dicts shaped for
    journey.contracts.Candidate.

    `offset` skips the first N hits of the same ranked set, for callers walking
    the window in pages (see query_appearance_window)."""
    extra: list[FieldCondition] = [
        FieldCondition(
            key="occurred_at_ts",
            range=Range(gte=int(window_start.timestamp()), lte=int(window_end.timestamp())),
        )
    ]
    if camera_ids:
        extra.append(
            FieldCondition(key="camera_id", match=MatchAny(any=[str(c) for c in camera_ids]))
        )

    raw = await appearance.search(
        tenant_id=tenant_id,
        vector=embedding,
        top_k=top_k,
        score_threshold=min_similarity,
        extra_must=extra,
        offset=offset,
    )

    out: list[dict] = []
    for r in raw:
        payload = r.get("payload") or {}
        cam = payload.get("camera_id")
        if cam is None:
            continue
        occurred = _coerce_dt(payload.get("occurred_at"), payload.get("occurred_at_ts"))
        if occurred is None:
            continue
        score = float(r.get("score") or 0.0)
        out.append(
            {
                "appearance_id": r["point_id"],
                "camera_id": uuid.UUID(str(cam)),
                "camera_code": payload.get("camera_code"),
                "camera_name": payload.get("camera_name"),
                # event_id links back to detection_events, which carries the
                # snapshot crop the live pipeline does NOT store in the Qdrant
                # payload — the route resolves it (see _attach_camera_codes).
                "event_id": payload.get("event_id"),
                "track_id": payload.get("track_id"),
                "occurred_at": occurred,
                # When the live pipeline wrote this record to the index. Absent
                # on records logged before that was recorded — left as None, so
                # the UI can tell "no delay known" from "no delay".
                "saved_at": _coerce_dt(payload.get("saved_at"), payload.get("saved_at_ts")),
                "similarity": score,
                "snapshot_uri": payload.get("snapshot_uri"),
                "face_similarity": score,
                # Clothing attributes (present once live body-logging is on) — read
                # by journey.body.BodyAttributes.from_payload for colour fusion.
                # These are extra keys; the Candidate model ignores them.
                "upper_color": payload.get("upper_color"),
                "lower_color": payload.get("lower_color"),
                "upper_rgb": payload.get("upper_rgb"),
                "lower_rgb": payload.get("lower_rgb"),
                # OSNet body vector + pose/quality for face+body fusion and
                # pose/quality weighting (present on appearances logged with
                # journey_body_logging on). Stripped before the API response.
                "body_vec": payload.get("body_vec"),
                "yaw": payload.get("yaw"),
                "pitch": payload.get("pitch"),
                "quality_score": payload.get("quality_score"),
            }
        )
    return out


def _coerce_dt(iso: object, ts: object) -> dt.datetime | None:
    if isinstance(ts, (int, float)):
        return dt.datetime.fromtimestamp(float(ts), tz=dt.timezone.utc)
    if isinstance(iso, str):
        try:
            parsed = dt.datetime.fromisoformat(iso.replace("Z", "+00:00"))
            return parsed if parsed.tzinfo else parsed.replace(tzinfo=dt.timezone.utc)
        except ValueError:
            return None
    return None


async def query_appearance_window(
    appearance: QdrantStore,
    *,
    tenant_id: uuid.UUID,
    embedding: list[float],
    window_start: dt.datetime,
    window_end: dt.datetime,
    min_similarity: float,
    camera_ids: list[uuid.UUID] | None,
    page_size: int,
    hard_cap: int,
    on_page: Callable[[list[dict]], None] | None = None,
) -> tuple[list[dict], bool]:
    """Walk the whole window in pages instead of taking one top_k slice.

    A single `top_k=5000` call answers "the 5000 best matches in this window",
    which on a busy day is a few hours of it — the tail is silently missing and
    nothing on the response says so. Paging asks for the same ranked set a page
    at a time until a short page proves it is exhausted, so a full day is
    covered, and stops at `hard_cap` so an absurd window (a month at a near-zero
    threshold) cannot walk the collection.

    Returns `(candidates, capped)`. `capped` is True only when the hard cap cut
    the walk short — i.e. the window still had matches we did not fetch. An
    exhausted window returns False however many hits it held.

    `on_page(page)` is called on each page as it arrives, before anything is
    kept. It exists for one reason: a candidate's payload carries a 512-float
    OSNet body vector, about 16 KB of Python objects, and the caller's first job
    is to fuse it into the similarity and then discard it. Done after the walk
    that is ~940 MB resident at a 50,000 hard cap — enough to have the container
    killed mid-search. Done per page it is one page's worth, about 19 MB, and the
    result is identical: fusion is per-candidate and reads nothing but the
    candidate itself, so it cannot depend on how the records were batched.
    """
    out: list[dict] = []
    seen: set = set()
    capped = False
    offset = 0

    while True:
        remaining = hard_cap - len(out)
        if remaining <= 0:
            # Landed exactly on the cap. Whether more exist is unknown from
            # here, so ask for one more hit rather than guess.
            probe = await query_appearance(
                appearance,
                tenant_id=tenant_id,
                embedding=embedding,
                window_start=window_start,
                window_end=window_end,
                min_similarity=min_similarity,
                camera_ids=camera_ids,
                top_k=1,
                offset=offset,
            )
            capped = bool(probe)
            break

        page = await query_appearance(
            appearance,
            tenant_id=tenant_id,
            embedding=embedding,
            window_start=window_start,
            window_end=window_end,
            min_similarity=min_similarity,
            camera_ids=camera_ids,
            top_k=min(page_size, remaining),
            offset=offset,
        )
        if not page:
            break

        # Before the page is kept, so the bulky per-candidate vectors never
        # accumulate across the walk.
        if on_page is not None:
            on_page(page)

        # Offset paging over an ANN set can repeat a point when the index moves
        # under us; the same appearance twice would inflate a block's hit count.
        for c in page:
            key = c.get("appearance_id")
            if key in seen:
                continue
            seen.add(key)
            out.append(c)

        # A short page means the window is exhausted. Count what Qdrant
        # returned, not what survived dedupe, or a single repeat would look
        # like the end of the window.
        if len(page) < min(page_size, remaining):
            break
        offset += len(page)

    return out, capped
