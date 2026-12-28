"""The one rule for whether this service holds a camera's NAME or its key.

Three answers read it — the journey route's stops, the Leaflet map builder and
the PDF report — and each of them used to carry its own copy. A camera named on
one and not on another reads as two cameras to the person comparing them, so
the rule is tested once, here, where it lives.

Pure; no GPU, Qdrant, Redis, Postgres or FastAPI needed. Run it anywhere:

    cd ai/face-service && python -m unittest vms_face.tests.test_journey_camera_naming -v
"""
from __future__ import annotations

import unittest

from vms_face.journey.naming import human_camera_name, is_human_camera_label

MONITOR_ID = "04b149863bc7441cafee03b7"


class IsHumanCameraLabelTest(unittest.TestCase):
    def test_a_key_is_not_a_label(self):
        self.assertFalse(is_human_camera_label(MONITOR_ID))
        self.assertFalse(is_human_camera_label("04b14986-3bc7-441c-afee-03b7"), "dashes do not make it a name")
        self.assertFalse(is_human_camera_label("04b14986_3bc7_441c_afee_03b7"))

    def test_a_name_is(self):
        self.assertTrue(is_human_camera_label("Main Gate"))
        self.assertTrue(is_human_camera_label("GATE-01"))
        self.assertTrue(is_human_camera_label("office 13 - Camera 03"))

    def test_short_hex_is_a_word_not_a_key(self):
        """"decade" and "beef" are hex. Sixteen characters is where a key starts."""
        self.assertTrue(is_human_camera_label("decade"))
        self.assertTrue(is_human_camera_label("Cafe"))

    def test_the_words_that_mean_no_name(self):
        for value in (None, "", "   ", "unknown", "None", "NULL"):
            self.assertFalse(is_human_camera_label(value), value)

    def test_the_browser_applies_the_same_test(self):
        """`looksLikeId` in the SPA's journey-model.js is this, inverted.

        If the two ever disagree, one of them labels a camera the other
        refuses to, and which one an operator sees depends on the screen.
        """
        self.assertFalse(is_human_camera_label("04b149863bc7441cafee03b7"))
        self.assertTrue(is_human_camera_label("CAM 01"))


class HumanCameraNameTest(unittest.TestCase):
    def test_a_typed_name_survives_exactly(self):
        self.assertEqual(human_camera_name("Main Gate", "GATE-01"), "Main Gate")
        self.assertEqual(human_camera_name("  Main Gate  ", "GATE-01"), "Main Gate")

    def test_the_auto_created_row_yields_nothing(self):
        """`_resolve_or_create_camera` writes the monitor id into BOTH columns.

        That is nearly every camera in this service's table, which is why the
        gateway, not this service, is where a journey gets its camera names.
        """
        self.assertIsNone(human_camera_name(MONITOR_ID, MONITOR_ID))

    def test_a_name_equal_to_the_code_is_the_id_echoed_back(self):
        """The second rule, and the one the first cannot cover.

        A monitor id of plain hex is caught as a key outright. One like
        "GATE-01" reads as a name — it is only the fact that it is ALSO the
        code that gives it away.
        """
        self.assertIsNone(human_camera_name("GATE-01", "GATE-01"))
        self.assertEqual(human_camera_name("GATE-01", "04b149863bc7441cafee03b7"), "GATE-01")

    def test_nothing_is_ever_substituted(self):
        """No placeholder, no number, no id, no empty string: None.

        The screen prints "Unnamed camera" only because this is None. An empty
        string renders as a blank label, which reads as a camera nobody named
        rather than as one we could not find, and a number invented here ("Camera
        01") reads as the operator's own camera number and is not one.
        """
        self.assertIsNone(human_camera_name(None, "GATE-01"))
        self.assertIsNone(human_camera_name("", "GATE-01"))
        self.assertIsNone(human_camera_name("unknown", "GATE-01"))

    def test_the_code_is_optional(self):
        """The map builder does not always have one to compare against."""
        self.assertEqual(human_camera_name("Main Gate"), "Main Gate")
        self.assertIsNone(human_camera_name(MONITOR_ID))


if __name__ == "__main__":
    unittest.main()
