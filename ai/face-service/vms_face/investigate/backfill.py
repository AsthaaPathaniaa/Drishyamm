"""Recording backfill (I-1): index a camera's past footage.

Cameras that weren't indexed live (no live AI, or the index was switched on
later) can still be searched: someone picks a camera and a time range, and we
run the same detect → track → summarise path as live cameras over the
recording segments THIS SERVER keeps (MediaMTX, `journey.recordings`).

    locate_window(camera, since, until)  → recording segments
      → skip segments that already have live-indexed tracks (no duplicates)
      → remove what an earlier backfill of the same range found (re-run = replace)
      → decode at `sample_fps` on the offline GPU queue (shared with file import)
      → tracks with source='backfill' on the real camera, dated by recording time

Never reads the NVR (rule 1): no recording on this server means a 404 and
nothing is pulled from the recorder. Backfilled tracks age out with normal
retention, like live ones (rule 9).

Job state lives in memory like file import and synopsis: a restart loses
running jobs; the page shows that and the range can be started again.
"""
from __future__ import annotations

import asyncio
import contextlib
import datetime as dt
import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Iterable, Sequence

from vms_face.core.logging import get_logger
from vms_face.investigate.video_index import Cancelled, Piece

log = get_logger(__name__)

BATCH = 16
MAX_JOBS_KEPT = 200          # finished jobs remembered for the status page


@dataclass
class BackfillJob:
    job_id: str
    tenant_id: uuid.UUID
    camera_id: uuid.UUID
    camera_code: str
    since: dt.datetime
    until: dt.datetime
    segments: list = field(default_factory=list, repr=False)   # recordings.WindowSegment, located at submit
    sample_fps: float = 8.0
    status: str = "queued"            # queued | indexing | ready | failed | cancelled
    progress: float = 0.0
    frames: int = 0
    tracks: int = 0
    pieces: int = 0                   # recording segments read
    skipped_live: int = 0             # segments skipped: already indexed live
    replaced: int = 0                 # tracks of an earlier backfill of this range, removed first
    footage_s: float = 0.0            # seconds of recording read
    error: str | None = None
    created_at: float = field(default_factory=time.time)
    started_at: float | None = None
    finished_at: float | None = None
    cancel: threading.Event = field(default_factory=threading.Event)

    def view(self) -> dict[str, Any]:
        took = (self.finished_at or time.time()) - self.started_at if self.started_at else None
        return {
            "job_id": self.job_id, "camera_code": self.camera_code, "status": self.status,
            "since": self.since.isoformat(), "until": self.until.isoformat(),
            "progress": round(self.progress, 4), "frames": self.frames, "tracks": self.tracks,
            "segments": self.pieces, "skipped_live": self.skipped_live, "replaced": self.replaced,
            "footage_s": round(self.footage_s, 1), "error": self.error,
            "took_s": round(took, 1) if took else None,
        }

    @property
    def active(self) -> bool:
        return self.status in ("queued", "indexing")


_jobs: dict[str, BackfillJob] = {}


def get_job(job_id: str) -> BackfillJob | None:
    return _jobs.get(job_id)


def jobs_for(tenant_id: uuid.UUID, camera_code: str | None = None) -> list[BackfillJob]:
    out = [j for j in _jobs.values() if j.tenant_id == tenant_id and (camera_code is None or j.camera_code == camera_code)]
    return sorted(out, key=lambda j: j.created_at, reverse=True)


def active_for_camera(tenant_id: uuid.UUID, camera_id: uuid.UUID) -> BackfillJob | None:
    return next((j for j in _jobs.values() if j.tenant_id == tenant_id and j.camera_id == camera_id and j.active), None)


def active_count() -> int:
    return sum(1 for j in _jobs.values() if j.active)


def submit(job: BackfillJob) -> BackfillJob:
    from vms_face.investigate import file_import

    _jobs[job.job_id] = job
    _forget_old()
    file_import.enqueue(job, run)
    return job


def cancel(job: BackfillJob) -> None:
    job.cancel.set()
    if job.status == "queued":
        job.status, job.finished_at = "cancelled", time.time()


def _forget_old() -> None:
    done = sorted((j for j in _jobs.values() if not j.active), key=lambda j: j.created_at)
    for j in done[: max(0, len(_jobs) - MAX_JOBS_KEPT)]:
        _jobs.pop(j.job_id, None)


# ── planning (pure) ────────────────────────────────────────────────


def _seg_span(seg) -> tuple[dt.datetime, dt.datetime]:
    a = seg.segment_started_at + dt.timedelta(seconds=seg.seek_sec)
    return a, a + dt.timedelta(seconds=seg.take_sec)


def plan(segments: Sequence, live_spans: Iterable[tuple[dt.datetime, dt.datetime]]) -> tuple[list[Piece], int]:
    """Recording segments → pieces to decode, skipping every segment that
    overlaps a live-indexed track (its people are in the index already; reading
    it again would put them there twice). Returns (pieces, skipped)."""
    spans = sorted(live_spans)
    pieces: list[Piece] = []
    skipped = 0
    for seg in segments:
        if seg.take_sec <= 0:
            continue
        a, b = _seg_span(seg)
        if any(la < b and lb > a for la, lb in spans):
            skipped += 1
            continue
        pieces.append(Piece(str(seg.path), float(seg.seek_sec), float(seg.take_sec), a.timestamp()))
    return pieces, skipped


# ── the job ────────────────────────────────────────────────────────


async def _live_spans(job: BackfillJob) -> list[tuple[dt.datetime, dt.datetime]]:
    from sqlalchemy import select

    from vms_face.domain.models import Track
    from vms_face.infra.postgres import session_scope

    async with session_scope() as s:
        rows = (await s.execute(select(Track.first_seen, Track.last_seen).where(
            Track.tenant_id == job.tenant_id, Track.camera_id == job.camera_id, Track.source == "live",
            Track.first_seen <= job.until, Track.last_seen >= job.since))).all()
    return [(a, b) for a, b in rows]


async def clear_backfill(tenant_id: uuid.UUID, camera_id: uuid.UUID, since: dt.datetime, until: dt.datetime) -> int:
    """Remove the backfilled tracks of one camera that start inside [since, until)
    (rows, points, vectors, crops), so running a range again replaces them.
    Tracks a case holds stay."""
    from qdrant_client.http.models import FieldCondition, Filter, IsEmptyCondition, MatchValue, PayloadField, Range
    from sqlalchemy import delete

    from vms_face.config import settings
    from vms_face.domain.models import Track
    from vms_face.infra.minio_store import get_object_store
    from vms_face.infra.postgres import session_scope
    from vms_face.infra.qdrant import get_qdrant_tracks

    async with session_scope() as s:
        res = await s.execute(delete(Track).where(
            Track.tenant_id == tenant_id, Track.camera_id == camera_id, Track.source == "backfill",
            Track.case_id.is_(None), Track.first_seen >= since, Track.first_seen < until,
        ).returning(Track.best_crop_key))
        keys = [k for (k,) in res.all() if k]
    store = get_qdrant_tracks()
    await store.client.delete(store.collection, points_selector=Filter(must=[
        FieldCondition(key="tenant_id", match=MatchValue(value=str(tenant_id))),
        FieldCondition(key="camera_id", match=MatchValue(value=str(camera_id))),
        FieldCondition(key="source", match=MatchValue(value="backfill")),
        FieldCondition(key="first_seen_ts", range=Range(gte=int(since.timestamp()), lt=int(until.timestamp()))),
        IsEmptyCondition(is_empty=PayloadField(key="case_id")),
    ]))

    def _rm() -> None:
        client = get_object_store()._client  # noqa: SLF001 — same as retention
        for k in keys:
            with contextlib.suppress(Exception):
                client.remove_object(settings.minio_bucket_investigate, k)

    if keys:
        await asyncio.get_running_loop().run_in_executor(None, _rm)
    return len(keys)


async def run(job: BackfillJob) -> None:
    from vms_face.investigate.file_import import _detector
    from vms_face.investigate.indexer import CameraIndexer, IndexWriter

    job.status, job.started_at = "indexing", time.time()
    pieces, job.skipped_live = plan(job.segments, await _live_spans(job))
    job.replaced = await clear_backfill(job.tenant_id, job.camera_id, job.since, job.until)
    total_s = sum(p.take_s or 0.0 for p in pieces) or 1.0
    loop = asyncio.get_running_loop()
    writer = IndexWriter()
    pending: list = []
    clock = {"t": job.since.timestamp()}

    def sink(summary):
        summary.source = "backfill"
        pending.append(summary)

    indexer = CameraIndexer(job.camera_id, job.tenant_id, sink, clock=lambda: clock["t"], heartbeat_s=1e9)
    vehicle_indexer = CameraIndexer(job.camera_id, job.tenant_id, sink, clock=lambda: clock["t"], heartbeat_s=1e9,
                                    object_class="vehicle")

    def flush(force: bool = False) -> None:
        while len(pending) >= BATCH or (force and pending):
            batch = pending[:BATCH]
            del pending[:BATCH]
            asyncio.run_coroutine_threadsafe(writer.write_batch(batch), loop).result()
            job.tracks += len(batch)

    def decode_all() -> None:
        from vms_face.infra.person_detector import detect_people_and_vehicles
        from vms_face.investigate.video_index import decode_piece

        det = _detector()
        done_s = 0.0
        for piece in pieces:
            def on_frame(img, ts: float, t: float, _base=done_s, _seek=piece.seek_s) -> None:
                clock["t"] = ts
                people, vehicles = detect_people_and_vehicles(det, img)
                indexer.step(img, people)
                vehicle_indexer.step(img, vehicles)
                job.frames += 1
                job.progress = min(0.99, (_base + max(0.0, t - _seek)) / total_s)
                flush()

            try:
                decode_piece(piece, sample_fps=job.sample_fps, on_frame=on_frame, cancel=job.cancel)
            except Cancelled:
                raise
            except Exception as e:      # one unreadable segment must not lose the rest of the range
                log.warning("backfill: segment unreadable", job_id=job.job_id, path=piece.path, err=str(e)[:200])
            done_s += piece.take_s or 0.0
            job.pieces += 1
            job.footage_s = done_s
        finish()

    def finish() -> None:
        indexer.flush()
        vehicle_indexer.flush()
        flush(force=True)

    try:
        await loop.run_in_executor(None, decode_all)
    except Cancelled:
        # What was found before the cancel stays (it is correct); running the
        # range again replaces it.
        await loop.run_in_executor(None, finish)
        job.status, job.finished_at = "cancelled", time.time()
        return
    job.status, job.progress, job.finished_at = "ready", 1.0, time.time()
    log.info("backfill indexed", job_id=job.job_id, camera=job.camera_code, tracks=job.tracks, frames=job.frames,
             segments=job.pieces, skipped_live=job.skipped_live, footage_s=round(job.footage_s, 1),
             seconds=round(job.finished_at - job.started_at, 1))
