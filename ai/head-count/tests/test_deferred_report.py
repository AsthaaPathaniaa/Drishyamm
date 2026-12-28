"""A camera a cap held back says so, and says WHICH cap.

The reason a camera was not started existed in exactly one place: a
`log.warning` inside the poll loop, on the AI box. The operator saw a ticked
camera with a grey rectangle where the picture should be, and the Head Count
page -- which could tell "being counted" from "switched on" -- still had to
guess at why, so it said "the detector has not started it yet" about a camera
that was never going to start.

ONE OF THE TWO CAPS CANNOT BE GUESSED FROM OUTSIDE. The page can see
`streams_online` and `max_streams` and work out that the service is full. It
cannot see the per-recorder cap at all: a camera held back because its NVR is
already sending four, while the service still has three slots free, looks
exactly like a camera that started a second ago. That is the case these tests
exist for.

They test the real `select_streams` and the real `health()`; nothing is
stubbed but the modules a laptop may not have installed.
"""
from __future__ import annotations

import sys
import time
import types
import unittest


def _stub_if_absent(name: str, **attrs) -> None:
    """Install a placeholder only when the real module is missing — CI has
    ultralytics and OpenCV and always imports its own."""
    try:                                    # pragma: no cover - CI path
        __import__(name)
        return
    except ModuleNotFoundError:             # pragma: no cover - lean machines
        module = types.ModuleType(name)
        for key, value in attrs.items():
            setattr(module, key, value)
        sys.modules[name] = module


_stub_if_absent("ultralytics", YOLO=object)
_stub_if_absent("cv2", CAP_PROP_BUFFERSIZE=38, VideoCapture=object)

from headcount.config import AppConfig                        # noqa: E402
from headcount.manager import StreamManager                   # noqa: E402
from headcount.source import (                                # noqa: E402
    CAMERAS_PATH, RECORDER_CAP, SERVICE_CAP, select_streams,
)


def cam(name, rtsp, **extra):
    return {"name": name, "monitorId": name, "rtsp": rtsp,
            "settings": {"headcount": {"enabled": True}}, **extra}


def relay(n, start=0):
    return [cam(f"c{i}", f"rtsp://stream-service:8554/cam_{i}")
            for i in range(start, start + n)]


class ServiceCapIsReported(unittest.TestCase):
    """The prompt's first scenario: max_streams 2, three cameras enabled."""

    def test_the_third_camera_is_reported_deferred(self):
        started, deferred = select_streams(relay(3), prefer_sub=False,
                                           max_streams=2, max_per_host=4)
        self.assertEqual([s.id for s in started], ["c0", "c1"])
        self.assertEqual(len(deferred), 1)
        self.assertEqual(deferred[0]["monitorId"], "c2")

    def test_it_names_the_cap_that_stopped_it_and_its_value(self):
        # Naming the cap is the difference between "something is full" and a
        # sentence an operator can act on or escalate.
        _, deferred = select_streams(relay(3), prefer_sub=False,
                                     max_streams=2, max_per_host=4)
        self.assertEqual(deferred[0]["reason"], SERVICE_CAP)
        self.assertEqual(deferred[0]["cap"], "max_streams")
        self.assertEqual(deferred[0]["capValue"], 2)

    def test_capvalue_is_a_plain_int_the_browser_can_compare(self):
        # Same trap the caps themselves had: a STRING compares as greater than
        # every number in JavaScript.
        _, deferred = select_streams(relay(3), prefer_sub=False,
                                     max_streams=2, max_per_host=4)
        self.assertIsInstance(deferred[0]["capValue"], int)

    def test_raising_the_cap_clears_it(self):
        """The next poll is the whole recovery path — there is no other."""
        _, deferred = select_streams(relay(3), prefer_sub=False,
                                     max_streams=8, max_per_host=4)
        self.assertEqual(deferred, [])

    def test_nothing_deferred_when_everything_fits(self):
        started, deferred = select_streams(relay(2), prefer_sub=False,
                                           max_streams=8, max_per_host=4)
        self.assertEqual(len(started), 2)
        self.assertEqual(deferred, [])


class RecorderCapIsReported(unittest.TestCase):
    """The case the page CANNOT infer, and the reason this change exists.

    Five cameras on one NVR with the service cap at 8: the service has room,
    so `counting >= max_streams` is false and the page's own guess says
    nothing is full. The fifth camera is still never opened.
    """

    def setUp(self):
        cams = [cam(f"n{i}", f"rtsp://10.0.0.5:554/ch{i}") for i in range(5)]
        self.started, self.deferred = select_streams(
            cams, prefer_sub=False, max_streams=8, max_per_host=4)

    def test_the_fifth_camera_is_held_back_with_room_to_spare(self):
        self.assertEqual(len(self.started), 4)
        self.assertLess(len(self.started), 8, "service cap is NOT the binding one")
        self.assertEqual(len(self.deferred), 1)

    def test_it_blames_the_recorder_not_the_service(self):
        d = self.deferred[0]
        self.assertEqual(d["reason"], RECORDER_CAP)
        self.assertEqual(d["cap"], "max_streams_per_host")
        self.assertEqual(d["capValue"], 4)

    def test_it_names_which_recorder_is_full(self):
        # A deployment has several. "A recorder is full" sends an operator to
        # check all of them.
        self.assertEqual(self.deferred[0]["host"], "10.0.0.5")

    def test_each_recorder_is_counted_on_its_own(self):
        cams = ([cam(f"a{i}", f"rtsp://10.0.0.1:554/ch{i}") for i in range(5)]
                + [cam(f"b{i}", f"rtsp://10.0.0.2:554/ch{i}") for i in range(5)])
        started, deferred = select_streams(cams, prefer_sub=False,
                                           max_streams=16, max_per_host=4)
        self.assertEqual(len(started), 8)
        self.assertEqual({d["host"] for d in deferred}, {"10.0.0.1", "10.0.0.2"})

    def test_a_relay_camera_is_never_blamed_on_a_recorder(self):
        """The relay exemption is deliberate and untouched: ten readers on the
        relay are still ONE session at the NVR, so none of them is deferred
        for a recorder's sake."""
        _, deferred = select_streams(relay(10), prefer_sub=False,
                                     max_streams=32, max_per_host=4)
        self.assertEqual(deferred, [])


class DeferredIsNotAnErrorBucket(unittest.TestCase):
    """Only a CAP defers a camera. The other ways a camera fails to start are
    already explained elsewhere, and repeating them here would have the page
    report a reason it would then contradict."""

    def test_an_offline_camera_is_not_called_deferred(self):
        # The VMS already says it is offline, and the page says so from the
        # camera row. Listing it as "waiting for capacity" would be a second,
        # wrong answer to the same question.
        cams = [cam("dead", "rtsp://stream-service:8554/cam_d", status="offline")]
        started, deferred = select_streams(cams, prefer_sub=False,
                                           max_streams=8, max_per_host=4)
        self.assertEqual(started, [])
        self.assertEqual(deferred, [])

    def test_a_camera_with_no_url_is_not_called_deferred(self):
        cams = [{"name": "x", "monitorId": "x",
                 "settings": {"headcount": {"enabled": True}}}]
        _, deferred = select_streams(cams, prefer_sub=False,
                                     max_streams=8, max_per_host=4)
        self.assertEqual(deferred, [])

    def test_offline_cameras_do_not_push_live_ones_into_deferred(self):
        """Dead cameras never consumed slots; they must not appear to."""
        cams = ([cam(f"d{i}", f"rtsp://stream-service:8554/cam_d{i}", status="offline")
                 for i in range(8)]
                + relay(2, start=90))
        started, deferred = select_streams(cams, prefer_sub=False,
                                           max_streams=4, max_per_host=4)
        self.assertEqual(len(started), 2)
        self.assertEqual(deferred, [])


class HealthCarriesTheDeferredSet(unittest.TestCase):
    """/health is the page's only window into this. The real `health()`, run
    against a stand-in carrying just what it touches — no model, no GPU."""

    @staticmethod
    def health_with(deferred):
        cfg = AppConfig(**{"source": {"enabled": True, "max_streams": 2,
                                      "max_streams_per_host": 4}})

        class Stand:
            config = cfg
            detectors = []
            _started_at = time.time()
            _deferred = tuple(deferred)

            def all_snapshots(self):
                return []

        return StreamManager.health(Stand())

    def test_the_entries_reach_health_whole(self):
        _, deferred = select_streams(relay(3), prefer_sub=False,
                                     max_streams=2, max_per_host=4)
        h = self.health_with(deferred)
        self.assertEqual(len(h["deferred"]), 1)
        self.assertEqual(h["deferred"][0]["monitorId"], "c2")
        self.assertEqual(h["deferred"][0]["reason"], SERVICE_CAP)
        self.assertEqual(h["deferred"][0]["capValue"], 2)

    def test_empty_is_a_list_not_a_missing_field(self):
        # "Nothing is held back" and "this service does not report that" are
        # different claims, and the page acts differently on them: the first
        # rules capacity out, the second falls back to guessing. They must not
        # arrive looking the same.
        h = self.health_with([])
        self.assertIn("deferred", h)
        self.assertEqual(h["deferred"], [])

    def test_health_hands_out_copies_not_its_own_rows(self):
        """A reader that edits a row must not corrupt what the next one sees."""
        _, deferred = select_streams(relay(3), prefer_sub=False,
                                     max_streams=2, max_per_host=4)
        h = self.health_with(deferred)
        h["deferred"][0]["capValue"] = 999
        self.assertEqual(deferred[0]["capValue"], 2)

    def test_the_fields_the_page_already_used_are_untouched(self):
        h = self.health_with([])
        for key in ("status", "uptime_seconds", "device", "streams_online",
                    "streams_total", "max_streams", "max_streams_per_host",
                    "version"):
            self.assertIn(key, h, f"{key} disappeared from /health")


class SetDeferredIsTheOnlyWriter(unittest.TestCase):
    """The poller publishes; /health reports. A FAILED poll must not clear the
    explanation, because it does not clear the workers either."""

    class Bare(StreamManager):
        def __init__(self):            # no detectors, no workers, no model
            self._deferred = ()

    def test_set_deferred_replaces_the_whole_set(self):
        m = self.Bare()
        m.set_deferred([{"monitorId": "a"}])
        self.assertEqual(len(m._deferred), 1)
        m.set_deferred([])
        self.assertEqual(m._deferred, ())

    def test_it_keeps_a_snapshot_the_caller_cannot_mutate_later(self):
        m = self.Bare()
        live = [{"monitorId": "a"}]
        m.set_deferred(live)
        live.append({"monitorId": "b"})
        self.assertEqual(len(m._deferred), 1)

    def test_none_is_treated_as_nothing_deferred(self):
        m = self.Bare()
        m.set_deferred(None)
        self.assertEqual(m._deferred, ())


class ThePollUrlIsSaidOnce(unittest.TestCase):
    """The loop and the startup log must name the SAME endpoint.

    They did not. When head count stopped polling the whole camera registry
    and moved to the eligibility endpoint, the loop was changed and the log
    line was not -- so the service announced `/api/internal/cameras` at
    startup and then polled somewhere else. Anyone debugging a missing camera
    read the greeting and checked the wrong route.
    """

    def test_the_url_the_loop_builds_carries_the_shared_path(self):
        import threading

        from headcount import source as src

        seen = {}

        def capture(url, token):
            seen["url"] = url
            stop.set()
            raise OSError("stop here — the URL is all this test wants")

        cfg = AppConfig(**{"source": {"enabled": True}})
        stop = threading.Event()
        real = src._fetch_cameras
        src._fetch_cameras = capture
        try:
            src._loop(object(), cfg.source, "http://backend", "tok", stop)
        finally:
            src._fetch_cameras = real

        self.assertEqual(seen["url"], "http://backend" + CAMERAS_PATH)

    def test_it_is_the_eligibility_endpoint_not_the_whole_registry(self):
        # /api/internal/cameras is every camera in the deployment. Polling it
        # is what let a camera whose AI was switched off carry on counting.
        self.assertEqual(CAMERAS_PATH, "/api/internal/headcount/cameras")


class ThePollLoopPublishesIt(unittest.TestCase):
    """select_streams computing a deferred set is no use if nothing carries it
    to /health. This drives the REAL `_loop` for one pass against a fake
    manager and a fake fetch."""

    class FakeManager:
        def __init__(self, stop):
            self.stop = stop
            self.deferred = None
            self.reconciled = None
            self.order = []

        def reconcile(self, streams):
            self.reconciled = streams
            self.order.append("reconcile")

        def set_deferred(self, deferred):
            self.deferred = deferred
            self.order.append("set_deferred")
            self.stop.set()          # one pass is enough

    def run_one_pass(self, fetch):
        import threading

        from headcount import source as src

        cfg = AppConfig(**{"source": {"enabled": True, "max_streams": 2,
                                      "max_streams_per_host": 4}})
        stop = threading.Event()
        mgr = self.FakeManager(stop)
        real_fetch = src._fetch_cameras
        src._fetch_cameras = fetch
        try:
            src._loop(mgr, cfg.source, "http://backend", "tok", stop)
        finally:
            src._fetch_cameras = real_fetch
        return mgr

    def test_a_successful_poll_publishes_the_deferred_set(self):
        mgr = self.run_one_pass(lambda url, token: relay(3))
        self.assertEqual(len(mgr.reconciled), 2)
        self.assertEqual(len(mgr.deferred), 1)
        self.assertEqual(mgr.deferred[0]["monitorId"], "c2")
        self.assertEqual(mgr.deferred[0]["reason"], SERVICE_CAP)

    def test_it_publishes_after_reconciling(self):
        # Otherwise /health can show a camera as deferred in the same breath
        # as the worker that was just started for it.
        mgr = self.run_one_pass(lambda url, token: relay(3))
        self.assertEqual(mgr.order, ["reconcile", "set_deferred"])

    def test_nothing_deferred_is_published_as_empty_not_skipped(self):
        # A camera that STOPS being deferred has to stop being reported, or
        # the page keeps naming a cap that was raised an hour ago.
        mgr = self.run_one_pass(lambda url, token: relay(1))
        self.assertEqual(mgr.deferred, [])

    def test_a_failed_poll_leaves_the_last_answer_alone(self):
        """It leaves the WORKERS alone, so it must leave their explanation
        alone too. Publishing an empty set here would tell every held-back
        camera it was merely slow to start."""
        import threading

        from headcount import source as src

        cfg = AppConfig(**{"source": {"enabled": True, "max_streams": 2}})
        stop = threading.Event()
        mgr = self.FakeManager(stop)

        def boom(url, token):
            stop.set()               # the loop exits after this pass
            raise OSError("backend unreachable")

        real_fetch = src._fetch_cameras
        src._fetch_cameras = boom
        try:
            src._loop(mgr, cfg.source, "http://backend", "tok", stop)
        finally:
            src._fetch_cameras = real_fetch

        self.assertIsNone(mgr.deferred, "a failed poll must not publish")
        self.assertIsNone(mgr.reconciled, "and must not reconcile either")


if __name__ == "__main__":
    unittest.main()
