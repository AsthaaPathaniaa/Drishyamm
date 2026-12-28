"""What GET /journey/map calls a camera, and the area it refuses to invent.

Pure functions; no GPU, Qdrant, Redis or Postgres needed.

Run inside the ai container:

    cd /srv/app/face_detection && python -m unittest vms_face.tests.test_journey_map_labels -v
"""
from __future__ import annotations

import datetime as dt
import unittest
import uuid

from vms_face.api.routes.journey import (
    _area_label,
    _camera_name,
    _events_to_stops,
    _stop_note,
    _stops_to_timeline,
)

MONITOR_ID = "04b149863bc7441cafee03b7"
T0 = dt.datetime(2026, 12, 21, 16, 6, 15, tzinfo=dt.timezone.utc)


def _event(
    camera_id: str,
    *,
    seconds: int,
    zone=None,
    location=None,
    name=None,
    code=None,
    kind="match",
    snapshot=None,
    quality=None,
    similarity=None,
):
    return {
        "event_id": str(uuid.uuid4()),
        "camera_id": camera_id,
        "camera_code": code,
        "camera_name": name,
        "location": location,
        "zone": zone,
        "kind": kind,
        "track_id": "t1",
        "snapshot_uri": snapshot,
        "quality_score": quality,
        "similarity": similarity,
        "occurred_at": T0 + dt.timedelta(seconds=seconds),
    }


class AreaLabelTest(unittest.TestCase):
    def test_an_unset_area_is_nothing_at_all(self):
        """The fix. This used to return the words "Area not mapped".

        A placeholder is a value, and the browser groups a journey by this
        field: every camera with no area shared one key, so two cameras on two
        doors collapsed into a single stop named after a place that does not
        exist, with the time at both added up under it.
        """
        self.assertIsNone(_area_label({}))
        self.assertIsNone(_area_label({"zone": None, "location": None}))
        self.assertIsNone(_area_label({"zone": "   "}), "whitespace is not an area")

    def test_a_real_area_still_wins(self):
        self.assertEqual(_area_label({"zone": "Reception"}), "Reception")
        self.assertEqual(_area_label({"location": "Block B"}), "Block B")
        self.assertEqual(
            _area_label({"zone": "Reception", "location": "Block B"}),
            "Reception",
            "zone is the camera's own answer and beats the broader location",
        )

    def test_a_stop_carries_no_area_rather_than_a_placeholder(self):
        stops = _events_to_stops([_event(MONITOR_ID, seconds=0)])
        self.assertEqual(len(stops), 1)
        self.assertIsNone(stops[0]["zone"])


class CameraLabelTest(unittest.TestCase):
    """What /journey/map calls a camera.

    Which STRINGS count as a name is tested in test_journey_camera_naming.py,
    where the rule lives: the map builder and the PDF report read the same one.
    These tests are about what this route does with the answer.
    """

    def test_a_real_name_is_used_as_given(self):
        self.assertEqual(
            _camera_name(_event("c1", seconds=0, name="Main Gate", code="GATE-01")),
            "Main Gate",
        )

    def test_the_invented_alias_is_gone(self):
        """Replaces the test that pinned "Camera 01", "Camera 02".

        This service used to number the cameras of one response in the order
        they appeared, because its own camera table holds the monitor id in the
        name column for nearly every camera. Those numbers were not the
        operator's camera numbers and changed between journeys of the same
        person. The name is resolved by the gateway now, from the VMS camera
        table, so this service answers with NOTHING and never with a number.
        """
        self.assertIsNone(_camera_name(_event("cam-b", seconds=0)))
        self.assertIsNone(_camera_name(_event("cam-a", seconds=1)))

    def test_a_name_that_is_only_the_monitor_id_is_not_a_name(self):
        """The auto-created row, which is nearly every row.

        `_resolve_or_create_camera` writes the monitor id into BOTH columns.
        A monitor id of plain hex is caught as an id outright; one like
        "GATE-01" is not, so the second rule catches it: a name equal to the
        code is the id echoed back, not something somebody typed.
        """
        self.assertIsNone(_camera_name(_event("c1", seconds=0, name=MONITOR_ID, code=MONITOR_ID)))
        self.assertIsNone(_camera_name(_event("c1", seconds=0, name="GATE-01", code="GATE-01")))

    def test_nothing_is_ever_a_placeholder(self):
        """No "Unknown", no "", no id, no number: the field is simply null.

        A placeholder is a value. The screen prints "Unnamed camera" only
        because this comes back as null — an empty string renders as a blank
        label, which reads as a camera nobody named rather than as one we could
        not find.
        """
        stops = _events_to_stops([_event(MONITOR_ID, seconds=0, code=MONITOR_ID, name=MONITOR_ID)])
        self.assertIsNone(stops[0]["camera_name"])
        self.assertEqual(stops[0]["camera_code"], MONITOR_ID, "the key still travels")
        self.assertNotIn("label", stops[0], "nothing here may name a camera")

    def test_the_timeline_carries_the_key_so_the_gateway_can_name_it(self):
        """Without the code on a timeline row the gateway cannot join it."""
        stops = _events_to_stops([_event(MONITOR_ID, seconds=0, code=MONITOR_ID)])
        row = _stops_to_timeline(stops)[0]
        self.assertEqual(row["camera_code"], MONITOR_ID)
        self.assertIsNone(row["camera_name"])

    def test_two_searches_over_different_windows_agree(self):
        """The defect as the operator met it, and the thing that proves it gone.

        The allocator numbered the cameras of ONE answer in the order it met
        them. Two searches over two windows meet the same cameras in different
        orders, so the same camera was "Camera 01" in one answer and "Camera
        02" in the next -- and an operator comparing a morning search with an
        afternoon one was comparing two numberings, not two journeys.

        Agreement is now by construction, because this service names nothing:
        what it returns per camera is its code and a null name, and the code is
        the same key in every answer.
        """
        def identity(stops):
            return {stop["camera_code"]: stop["camera_name"] for stop in stops}

        # Two windows that share both cameras, meeting them in opposite orders.
        first = identity(_events_to_stops([
            _event("cam-b", seconds=0, code="m-b", name="m-b"),
            _event("cam-a", seconds=2, code="m-a", name="m-a"),
        ]))
        second = identity(_events_to_stops([
            _event("cam-a", seconds=0, code="m-a", name="m-a"),
            _event("cam-b", seconds=2, code="m-b", name="m-b"),
        ]))

        self.assertEqual(first, second, "the same camera, named the same way in both")
        self.assertEqual(first, {"m-a": None, "m-b": None}, "which is to say: not named here at all")

    def test_the_premise_the_allocator_this_replaced_disagreed(self):
        """THE PREMISE. Without this the test above passes on an empty promise.

        This is the deleted allocator, restored here and nowhere else, run over
        the same two windows. It must disagree -- that disagreement is the
        defect, and a test that cannot show it is not testing anything. If this
        ever stops disagreeing, the allocator was not what caused the symptom
        and the test above is resting on the wrong premise.
        """
        def allocate(codes):
            aliases: dict[str, str] = {}
            for code in codes:
                if code not in aliases:
                    aliases[code] = f"Camera {len(aliases) + 1:02d}"
            return aliases

        first = allocate(["m-b", "m-a"])
        second = allocate(["m-a", "m-b"])
        self.assertNotEqual(first, second)
        self.assertEqual(first["m-b"], "Camera 01")
        self.assertEqual(second["m-b"], "Camera 02", "one camera, two numbers, two searches")

    def test_the_note_names_no_camera(self):
        """It used to read "Seen 3 times at Camera 01"."""
        note = _stop_note({"event_count": 3, "duration_sec": 240, "zone": None})
        self.assertNotIn("Camera", note)
        self.assertEqual(note, "Seen 3 times over 4 min")
        self.assertEqual(
            _stop_note({"type": "alert", "zone": "Reception"}),
            "Needs review in Reception",
            "the area is this service's own setting and stays",
        )
        self.assertEqual(_stop_note({"type": "alert"}), "Needs review")


class StopShapeTest(unittest.TestCase):
    """What the route makes of a run, once journey/runs.py has decided it is one.

    The RULE — which camera, how wide a gap ends a stop, that an alert is never
    absorbed, which frame is the picture — is tested in
    test_journey_stop_runs.py, which needs neither FastAPI nor a database.
    These are about the wiring: that the route reads that answer and that the
    fields it builds from it describe the run and not the whole journey.
    """

    def test_a_merged_run_reports_its_own_span_and_count(self):
        stops = _events_to_stops([_event(MONITOR_ID, seconds=s) for s in (0, 30, 60, 90)])
        self.assertEqual(len(stops), 1)
        self.assertEqual(stops[0]["event_count"], 4)
        self.assertEqual(stops[0]["duration_sec"], 90)
        self.assertEqual(stops[0]["note"], "Seen 4 times over 1 min")

    def test_a_return_visit_gets_its_own_duration_not_the_day_s(self):
        """The defect this closes, as a stop field rather than as a rule.

        Before the gap, these two were one stop with duration_sec 28800 and a
        note reading "Seen 2 times over 8 hours".
        """
        stops = _events_to_stops([
            _event(MONITOR_ID, seconds=0),
            _event(MONITOR_ID, seconds=8 * 60 * 60),
        ])
        self.assertEqual(len(stops), 2)
        self.assertEqual([s["duration_sec"] for s in stops], [0, 0])
        self.assertEqual([s["event_count"] for s in stops], [1, 1])
        self.assertEqual([s["note"] for s in stops], ["Seen once", "Seen once"])

    def test_every_stop_carries_its_break_count(self):
        """Counted here because the browser never receives the frames behind a
        stop — and on a capped journey could not count them if it did."""
        stops = _events_to_stops([_event(MONITOR_ID, seconds=s) for s in (0, 120, 130, 280)])
        self.assertEqual(len(stops), 1)
        self.assertEqual(stops[0]["break_count"], 2)
        self.assertEqual(_stops_to_timeline(stops)[0]["break_count"], 2)

    def test_a_still_run_reports_no_breaks(self):
        stops = _events_to_stops([_event(MONITOR_ID, seconds=s * 10) for s in range(20)])
        self.assertEqual(stops[0]["break_count"], 0)

    def test_an_alert_is_its_own_stop_and_the_run_resumes_after_it(self):
        stops = _events_to_stops([
            _event(MONITOR_ID, seconds=0),
            _event(MONITOR_ID, seconds=10, kind="alert"),
            _event(MONITOR_ID, seconds=20),
        ])
        self.assertEqual([s["type"] for s in stops], ["start", "alert", "normal"])
        self.assertEqual(stops[1]["note"], "Needs review")
        self.assertEqual(
            stops[2]["type"],
            "normal",
            "only the first stop of a journey is its start, however it was cut",
        )

    def test_the_stop_picture_is_the_best_frame_of_the_run(self):
        stops = _events_to_stops([
            _event(MONITOR_ID, seconds=0, snapshot="s3://clear", quality=0.9, similarity=0.8),
            _event(MONITOR_ID, seconds=10, snapshot="s3://leaving", quality=0.1, similarity=0.4),
        ])
        self.assertEqual(stops[0]["snapshot_uri"], "s3://clear")

    def test_the_latest_event_id_is_still_the_run_s_last(self):
        """The picture and the cursor answer two questions. The clip the player
        opens is anchored on the run's LAST event, which is unchanged; only the
        still shown on the card moved to the best frame."""
        events = [
            _event(MONITOR_ID, seconds=0, snapshot="s3://clear", quality=0.9, similarity=0.8),
            _event(MONITOR_ID, seconds=10, snapshot="s3://leaving", quality=0.1, similarity=0.4),
        ]
        stops = _events_to_stops(events)
        self.assertEqual(stops[0]["latest_event_id"], events[-1]["event_id"])

    def test_the_gap_is_the_caller_s_to_set(self):
        pair = [_event(MONITOR_ID, seconds=0), _event(MONITOR_ID, seconds=120)]
        self.assertEqual(len(_events_to_stops(pair, gap_sec=60)), 2)
        self.assertEqual(len(_events_to_stops(pair, gap_sec=600)), 1)


if __name__ == "__main__":
    unittest.main()
