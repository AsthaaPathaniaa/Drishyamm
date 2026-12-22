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
    _camera_label,
    _events_to_stops,
    _is_human_camera_label,
)

MONITOR_ID = "04b149863bc7441cafee03b7"
T0 = dt.datetime(2026, 12, 21, 16, 6, 15, tzinfo=dt.timezone.utc)


def _event(camera_id: str, *, seconds: int, zone=None, location=None, name=None, code=None):
    return {
        "event_id": str(uuid.uuid4()),
        "camera_id": camera_id,
        "camera_code": code,
        "camera_name": name,
        "location": location,
        "zone": zone,
        "kind": "match",
        "track_id": "t1",
        "snapshot_uri": None,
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
    def test_a_monitor_id_is_not_a_name(self):
        self.assertFalse(_is_human_camera_label(MONITOR_ID))
        self.assertFalse(_is_human_camera_label("04b14986-3bc7-441c-afee-03b7"))
        self.assertTrue(_is_human_camera_label("Main Gate"))
        self.assertTrue(_is_human_camera_label("GATE-01"))

    def test_a_real_name_is_used_as_given(self):
        aliases: dict[str, str] = {}
        self.assertEqual(
            _camera_label(_event("c1", seconds=0, name="Main Gate"), aliases),
            "Main Gate",
        )
        self.assertEqual(aliases, {}, "a named camera needs no alias")

    def test_an_unnamed_camera_still_gets_an_invented_alias(self):
        """Pins today's behaviour, which is a KNOWN GAP, not a feature.

        The face service auto-creates its camera row with the monitor id in the
        name field, so almost every camera lands here and is numbered in the
        order it happens to appear IN THIS RESPONSE. Those numbers are not the
        operator's camera numbers and are not stable between journeys.

        Case book chapter 28, prompt A, teaches the row its real name. When it
        lands, this test should fail and be replaced by one asserting the real
        name — that failure is the point of writing it down now.
        """
        aliases: dict[str, str] = {}
        first = _camera_label(_event("cam-b", seconds=0), aliases)
        second = _camera_label(_event("cam-a", seconds=1), aliases)
        self.assertEqual(first, "Camera 01")
        self.assertEqual(second, "Camera 02")
        self.assertEqual(
            _camera_label(_event("cam-b", seconds=2), aliases),
            "Camera 01",
            "within one response an alias at least stays put",
        )


if __name__ == "__main__":
    unittest.main()
