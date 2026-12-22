"""Recording backfill (I-1): which segments are read, tenant scoping, the API.

    cd /srv/app/face_detection && python -m unittest vms_face.tests.test_investigate_backfill -v
"""
from __future__ import annotations

import asyncio
import datetime as dt
import threading
import unittest
import uuid
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from vms_face.investigate import backfill as bf
from vms_face.investigate import file_import as fi

TENANT = uuid.UUID("11111111-1111-1111-1111-111111111111")
OTHER = uuid.UUID("99999999-9999-9999-9999-999999999999")
T0 = dt.datetime(2026, 12, 1, 10, 0, tzinfo=dt.timezone.utc)


def seg(start_min: float, seek: float = 0.0, take: float = 60.0, name: str | None = None):
    return SimpleNamespace(path=Path(name or f"/rec/{start_min}.mp4"), seek_sec=seek, take_sec=take,
                           segment_started_at=T0 + dt.timedelta(minutes=start_min))


def at(minutes: float) -> dt.datetime:
    return T0 + dt.timedelta(minutes=minutes)


def job(tenant=TENANT, camera=None, **kw) -> bf.BackfillJob:
    return bf.BackfillJob(job_id=str(uuid.uuid4()), tenant_id=tenant, camera_id=camera or uuid.uuid4(),
                          camera_code=kw.pop("code", "cam-1"), since=T0, until=at(60), **kw)


class PlanTest(unittest.TestCase):
    def test_reads_every_segment_when_nothing_was_indexed_live(self):
        pieces, skipped = bf.plan([seg(0), seg(1), seg(2)], [])
        self.assertEqual(skipped, 0)
        self.assertEqual([p.path for p in pieces], ["/rec/0.mp4", "/rec/1.mp4", "/rec/2.mp4"])

    def test_skips_segments_that_already_have_live_tracks(self):
        # A live track from 1:10 to 2:20 touches the second and third segments.
        pieces, skipped = bf.plan([seg(0), seg(1), seg(2), seg(3)], [(at(1 + 10 / 60), at(2 + 20 / 60))])
        self.assertEqual(skipped, 2)
        self.assertEqual([p.path for p in pieces], ["/rec/0.mp4", "/rec/3.mp4"])

    def test_a_track_that_only_touches_the_edge_does_not_skip(self):
        pieces, skipped = bf.plan([seg(0), seg(1)], [(at(-1), at(0))])
        self.assertEqual((len(pieces), skipped), (2, 0))

    def test_piece_is_dated_at_its_seek_point(self):
        (p,), _ = bf.plan([seg(0, seek=15, take=45)], [])
        self.assertEqual((p.seek_s, p.take_s), (15.0, 45.0))
        self.assertEqual(p.start_ts, (T0 + dt.timedelta(seconds=15)).timestamp())

    def test_empty_slices_are_ignored(self):
        pieces, skipped = bf.plan([seg(0, take=0)], [])
        self.assertEqual((pieces, skipped), ([], 0))


class RegistryTest(unittest.TestCase):
    def setUp(self):
        self._saved = dict(bf._jobs)
        bf._jobs.clear()

    def tearDown(self):
        bf._jobs.clear()
        bf._jobs.update(self._saved)

    def test_a_tenant_only_sees_its_own_jobs(self):
        mine, theirs = job(), job(tenant=OTHER)
        bf._jobs.update({mine.job_id: mine, theirs.job_id: theirs})
        self.assertEqual(bf.jobs_for(TENANT), [mine])
        self.assertEqual(bf.jobs_for(OTHER), [theirs])
        self.assertEqual(bf.jobs_for(TENANT, "other-cam"), [])

    def test_one_active_job_per_camera(self):
        cam = uuid.uuid4()
        j = job(camera=cam)
        bf._jobs[j.job_id] = j
        self.assertIs(bf.active_for_camera(TENANT, cam), j)
        self.assertIsNone(bf.active_for_camera(OTHER, cam))
        j.status = "ready"
        self.assertIsNone(bf.active_for_camera(TENANT, cam))

    def test_cancelling_a_queued_job_marks_it_at_once(self):
        j = job()
        bf.cancel(j)
        self.assertTrue(j.cancel.is_set())
        self.assertEqual(j.status, "cancelled")

    def test_cancelling_a_running_job_leaves_the_status_to_the_worker(self):
        j = job(status="indexing")
        bf.cancel(j)
        self.assertTrue(j.cancel.is_set())
        self.assertEqual(j.status, "indexing")

    def test_old_finished_jobs_are_forgotten_running_ones_never(self):
        with mock.patch.object(bf, "MAX_JOBS_KEPT", 2):
            running = job(status="indexing", created_at=0)
            done = [job(status="ready", created_at=i + 1) for i in range(3)]
            for j in [running, *done]:
                bf._jobs[j.job_id] = j
            bf._forget_old()
            self.assertIn(running.job_id, bf._jobs)
            self.assertEqual(len(bf._jobs), 2)
            self.assertIn(done[-1].job_id, bf._jobs)


class SharedQueueTest(unittest.TestCase):
    """File import and backfill share one offline queue: one decode at a time."""

    def setUp(self):
        fi._queue, fi._worker = None, None

    def tearDown(self):
        if fi._worker is not None:
            fi._worker.cancel()
        fi._queue, fi._worker = None, None

    def test_runs_in_order_skips_cancelled_and_survives_a_failure(self):
        ran: list[str] = []

        def make(name):
            return SimpleNamespace(name=name, cancel=threading.Event(), status="queued", error=None, finished_at=None)

        async def runner(j):
            if j.name == "boom":
                raise RuntimeError("bad file")
            ran.append(j.name)
            j.status = "ready"

        async def go():
            a, boom, skipped, b = make("a"), make("boom"), make("skipped"), make("b")
            skipped.cancel.set()
            for j in (a, boom, skipped, b):
                fi.enqueue(j, runner)
            for _ in range(50):
                if b.status == "ready":
                    break
                await asyncio.sleep(0.01)
            return a, boom, skipped, b

        a, boom, skipped, b = asyncio.run(go())
        self.assertEqual(ran, ["a", "b"])
        self.assertEqual((boom.status, boom.error), ("failed", "bad file"))
        self.assertEqual(skipped.status, "cancelled")


class RunTest(unittest.TestCase):
    """run() with the GPU parts faked: what gets written, and how it ends."""

    def run_job(self, segments, live=(), decode=None):
        written: list = []

        class FakeIndexer:
            def __init__(self, camera_id, tenant_id, sink, clock, heartbeat_s, object_class="person"):
                self.sink, self.clock, self.object_class = sink, clock, object_class

            def step(self, img, boxes):
                if self.object_class == "person" and boxes:
                    self.sink(SimpleNamespace(source="live", ts=self.clock()))

            def flush(self):
                pass

        class FakeWriter:
            async def write_batch(self, batch):
                written.extend(batch)

        def default_decode(piece, *, sample_fps, on_frame, cancel, on_open=None):
            on_frame(object(), piece.start_ts, piece.seek_s)
            return 1

        async def live_spans(_job):
            return list(live)

        async def cleared(*_a):
            return 3

        j = job(segments=segments)
        with mock.patch.object(bf, "_live_spans", side_effect=live_spans), \
                mock.patch.object(bf, "clear_backfill", side_effect=cleared), \
                mock.patch("vms_face.investigate.indexer.CameraIndexer", FakeIndexer), \
                mock.patch("vms_face.investigate.indexer.IndexWriter", FakeWriter), \
                mock.patch("vms_face.investigate.file_import._detector", return_value=None), \
                mock.patch("vms_face.infra.person_detector.detect_people_and_vehicles", return_value=([(0, 0, 9, 9, 0.9)], [])), \
                mock.patch("vms_face.investigate.video_index.decode_piece", side_effect=decode or default_decode):
            asyncio.run(bf.run(j))
        return j, written

    def test_writes_backfill_tracks_dated_by_recording_time(self):
        j, written = self.run_job([seg(0), seg(1), seg(2)], live=[(at(1.2), at(1.5))])
        self.assertEqual(j.status, "ready")
        self.assertEqual((j.pieces, j.skipped_live, j.replaced), (2, 1, 3))
        self.assertEqual({w.source for w in written}, {"backfill"})
        self.assertEqual([w.ts for w in written], [at(0).timestamp(), at(2).timestamp()])
        self.assertEqual((j.tracks, j.progress), (2, 1.0))

    def test_an_unreadable_segment_does_not_lose_the_rest(self):
        def decode(piece, *, sample_fps, on_frame, cancel, on_open=None):
            if piece.path.endswith("/1.mp4"):
                raise OSError("corrupt")
            on_frame(object(), piece.start_ts, 0.0)
            return 1

        j, written = self.run_job([seg(0), seg(1), seg(2)], decode=decode)
        self.assertEqual((j.status, j.pieces, len(written)), ("ready", 3, 2))

    def test_cancel_keeps_what_was_found(self):
        from vms_face.investigate.video_index import Cancelled

        def decode(piece, *, sample_fps, on_frame, cancel, on_open=None):
            if piece.path.endswith("/1.mp4"):
                raise Cancelled("cancelled")
            on_frame(object(), piece.start_ts, 0.0)
            return 1

        j, written = self.run_job([seg(0), seg(1), seg(2)], decode=decode)
        self.assertEqual((j.status, len(written)), ("cancelled", 1))


class FakeResult:
    def __init__(self, cam):
        self._cam = cam

    def scalars(self):
        return self

    def first(self):
        return self._cam


class FakeSession:
    def __init__(self, cam):
        self.cam = cam

    async def execute(self, _stmt):
        return FakeResult(self.cam)


class BackfillApiTest(unittest.TestCase):
    def setUp(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient

        from vms_face.api import deps
        from vms_face.api.routes import investigate as r
        from vms_face.config import settings

        self.settings = settings
        self._old = settings.investigate_index_enabled
        settings.investigate_index_enabled = True
        self._saved = dict(bf._jobs)
        bf._jobs.clear()
        self.cam = SimpleNamespace(id=uuid.uuid4(), code="cam-1", enabled=True, config_json={})
        self.tenant = TENANT
        app = FastAPI()
        app.include_router(r.router)

        async def db():
            yield FakeSession(self.cam)

        app.dependency_overrides[deps.current_tenant_id] = lambda: self.tenant
        app.dependency_overrides[deps.operator_id] = lambda: "tester"
        app.dependency_overrides[deps.db_session] = db
        self.client = TestClient(app)
        self.segments = [seg(0)]
        self.submitted: list[bf.BackfillJob] = []

        def fake_submit(j):
            bf._jobs[j.job_id] = j
            self.submitted.append(j)
            return j

        async def no_audit(**kw):
            self.audited = kw

        self.audited = None
        self.patches = [
            mock.patch("vms_face.journey.recordings.locate_window", side_effect=lambda *a, **k: self.segments),
            mock.patch.object(bf, "submit", side_effect=fake_submit),
            mock.patch("vms_face.services.audit.record", side_effect=no_audit),
        ]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        self.settings.investigate_index_enabled = self._old
        bf._jobs.clear()
        bf._jobs.update(self._saved)

    def body(self, **kw):
        since = kw.pop("since", T0)
        until = kw.pop("until", since + dt.timedelta(hours=1))
        return {"camera_code": "cam-1", "since": since.isoformat(), "until": until.isoformat(),
                "scope_codes": ["cam-1"], **kw}

    def test_starts_a_job_for_the_callers_tenant_and_audits_it(self):
        res = self.client.post("/investigate/backfill", json=self.body())
        self.assertEqual(res.status_code, 202, res.text)
        (j,) = self.submitted
        self.assertEqual((j.tenant_id, j.camera_id, j.segments), (TENANT, self.cam.id, self.segments))
        self.assertEqual(res.json()["status"], "queued")
        self.assertEqual(self.audited["action"], "investigate_backfill")
        self.assertEqual(self.audited["tenant_id"], TENANT)

    def test_no_recordings_on_this_server_is_a_404_never_the_nvr(self):
        self.segments = []
        res = self.client.post("/investigate/backfill", json=self.body())
        self.assertEqual(res.status_code, 404)
        self.assertIn("recordings", res.json()["detail"])
        self.assertEqual(self.submitted, [])

    def test_range_checks(self):
        too_long = self.body(until=T0 + dt.timedelta(hours=self.settings.investigate_backfill_max_hours + 1))
        backwards = self.body(until=T0 - dt.timedelta(minutes=1))
        future = self.body(since=dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=1))
        for b in (too_long, backwards, future):
            self.assertEqual(self.client.post("/investigate/backfill", json=b).status_code, 422, b)
        self.assertEqual(self.submitted, [])

    def test_a_range_running_into_the_future_is_cut_at_now(self):
        since = dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=30)
        res = self.client.post("/investigate/backfill", json=self.body(since=since, until=since + dt.timedelta(hours=2)))
        self.assertEqual(res.status_code, 202, res.text)
        self.assertLessEqual(self.submitted[0].until, dt.datetime.now(dt.timezone.utc))

    def test_camera_outside_the_callers_scope_is_404(self):
        self.assertEqual(self.client.post("/investigate/backfill", json=self.body(scope_codes=["other"])).status_code, 404)
        self.assertEqual(self.submitted, [])

    def test_a_camera_without_live_ai_is_registered_switched_off(self):
        from vms_face.api.routes import investigate as r

        created = SimpleNamespace(id=uuid.uuid4(), code="cam-1", enabled=False, config_json={"backfill_only": True})
        calls = []

        async def fake(session, tenant_id, code):
            calls.append((tenant_id, code))
            return created

        self.cam = None
        with mock.patch.object(r, "_backfill_camera", side_effect=fake):
            res = self.client.post("/investigate/backfill", json=self.body())
        self.assertEqual(res.status_code, 202, res.text)
        self.assertEqual(calls, [(TENANT, "cam-1")])
        self.assertEqual(self.submitted[0].camera_id, created.id)

    def test_imported_videos_are_not_backfilled(self):
        res = self.client.post("/investigate/backfill", json=self.body(camera_code="file:abc", scope_codes=["file:abc"]))
        self.assertEqual(res.status_code, 422)

    def test_second_job_on_the_same_camera_is_409(self):
        self.assertEqual(self.client.post("/investigate/backfill", json=self.body()).status_code, 202)
        res = self.client.post("/investigate/backfill", json=self.body())
        self.assertEqual(res.status_code, 409)
        self.assertEqual(res.json()["detail"]["job"]["job_id"], self.submitted[0].job_id)

    def test_another_tenant_cannot_see_or_cancel_the_job(self):
        job_id = self.client.post("/investigate/backfill", json=self.body()).json()["job_id"]
        self.assertEqual(self.client.get(f"/investigate/backfill/{job_id}").status_code, 200)
        self.assertEqual(len(self.client.get("/investigate/backfill").json()["jobs"]), 1)
        self.tenant = OTHER
        self.assertEqual(self.client.get(f"/investigate/backfill/{job_id}").status_code, 404)
        self.assertEqual(self.client.delete(f"/investigate/backfill/{job_id}").status_code, 404)
        self.assertEqual(self.client.get("/investigate/backfill").json()["jobs"], [])
        self.assertFalse(self.submitted[0].cancel.is_set())

    def test_cancel(self):
        job_id = self.client.post("/investigate/backfill", json=self.body()).json()["job_id"]
        res = self.client.delete(f"/investigate/backfill/{job_id}")
        self.assertEqual(res.json()["status"], "cancelled")
        self.assertTrue(self.submitted[0].cancel.is_set())

    def test_staged_recorder_files_are_read_with_local_segments_in_time_order(self):
        import tempfile

        with tempfile.TemporaryDirectory() as root:
            staged = Path(root, "job1", "a.mp4")
            staged.parent.mkdir()
            staged.write_bytes(b"x")
            old = self.settings.investigate_staging_root
            self.settings.investigate_staging_root = root
            try:
                self.segments = [seg(30)]
                b = self.body(files=[{"path": str(staged), "start": T0.isoformat(), "duration_s": 300}])
                res = self.client.post("/investigate/backfill", json=b)
            finally:
                self.settings.investigate_staging_root = old
        self.assertEqual(res.status_code, 202, res.text)
        segs = self.submitted[0].segments
        self.assertEqual([str(x.path) for x in segs], [str(staged.resolve()), "/rec/30.mp4"])
        self.assertEqual((segs[0].seek_sec, segs[0].take_sec, segs[0].segment_started_at), (0.0, 300.0, T0))
        self.assertEqual(self.audited["metadata"]["from_recorder"], 1)

    def test_recorder_files_alone_are_enough(self):
        import tempfile

        self.segments = []
        with tempfile.TemporaryDirectory() as root:
            Path(root, "a.mp4").write_bytes(b"x")
            old = self.settings.investigate_staging_root
            self.settings.investigate_staging_root = root
            try:
                res = self.client.post("/investigate/backfill", json=self.body(
                    files=[{"path": str(Path(root, "a.mp4")), "start": T0.isoformat(), "duration_s": 60}]))
            finally:
                self.settings.investigate_staging_root = old
        self.assertEqual(res.status_code, 202, res.text)

    def test_a_file_outside_the_staging_folder_is_refused(self):
        res = self.client.post("/investigate/backfill", json=self.body(
            files=[{"path": "/etc/passwd", "start": T0.isoformat(), "duration_s": 60}]))
        self.assertEqual(res.status_code, 422)
        self.assertEqual(self.submitted, [])

    def test_coverage_merges_touching_segments(self):
        self.segments = [seg(0), seg(1), seg(5, seek=10, take=20)]
        res = self.client.get("/investigate/backfill/coverage", params={
            "camera_code": "cam-1", "since": T0.isoformat(), "until": at(10).isoformat()})
        self.assertEqual(res.status_code, 200, res.text)
        spans = [[dt.datetime.fromisoformat(a), dt.datetime.fromisoformat(b)] for a, b in res.json()["spans"]]
        self.assertEqual(spans, [[at(0), at(2)], [at(5) + dt.timedelta(seconds=10), at(5) + dt.timedelta(seconds=30)]])

    def test_coverage_needs_no_ai_camera_and_reports_nothing_when_nothing_is_recorded(self):
        self.cam = None
        self.segments = []
        res = self.client.get("/investigate/backfill/coverage", params={
            "camera_code": "x", "since": T0.isoformat(), "until": at(10).isoformat()})
        self.assertEqual((res.status_code, res.json()), (200, {"spans": []}))

    def test_everything_is_404_while_the_index_is_off(self):
        self.settings.investigate_index_enabled = False
        self.assertEqual(self.client.post("/investigate/backfill", json=self.body()).status_code, 404)
        self.assertEqual(self.client.get("/investigate/backfill").status_code, 404)


if __name__ == "__main__":
    unittest.main()
