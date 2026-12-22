"""Words beyond the chips ("man, headphones") must filter, not just re-order:
a man without headphones is not a result for "man, headphones"."""
import datetime as dt
import unittest

import numpy as np

from vms_face.investigate.query_parser import parse
from vms_face.investigate.search import (
    CONTRAST_MIN, CONTRAST_SPREAD, apply_contrast, baseline_text, contrast_texts,
)

NOW = dt.datetime(2026, 12, 22, 8, 0, tzinfo=dt.timezone.utc)


class ParserExtraWordsTest(unittest.TestCase):
    def test_words_beyond_the_chips_are_listed(self):
        self.assertEqual(parse("man, headphone", now=NOW).extra_words, ["headphone"])
        self.assertEqual(parse("man in red top with headphones", now=NOW).extra_words, ["headphones"])
        self.assertEqual(parse("red top, backpack", now=NOW).extra_words, ["backpack"])

    def test_chips_alone_have_no_extra_words(self):
        for q in ("man", "man, red top", "black top", "person", "white car"):
            p = parse(q, now=NOW)
            self.assertFalse(p.extra, q)
            self.assertEqual(p.extra_words, [], q)


class BaselineTest(unittest.TestCase):
    def test_baseline_says_what_the_chips_say(self):
        self.assertEqual(baseline_text("person", gender="male"), "a photo of a man")
        self.assertEqual(baseline_text(None, gender="female", top="red"), "a photo of a woman wearing a red top")
        self.assertEqual(baseline_text("person"), "a photo of a person")
        self.assertEqual(baseline_text("vehicle", vehicle_colour="white", vehicle_type="car"), "a photo of a white car")

    def test_contrast_leaves_out_the_asked_object(self):
        probe, others = contrast_texts("a photo of a man", ["headphones"])
        self.assertEqual(probe, "a photo of a man with headphones")
        self.assertNotIn("a photo of a man with headphones", others)
        self.assertIn("a photo of a man with a cup", others)


def hit(i, vec):
    return {"id": str(i), "cosine": 0.1, "vector": vec, "payload": {}}


class ApplyContrastTest(unittest.TestCase):
    probe = np.array([1.0, 0.0, 0.0], dtype=np.float32)
    others = np.array([[0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], dtype=np.float32)

    def test_only_pictures_that_fit_the_words_better_than_everyday_objects_stay(self):
        fits = hit(1, [0.10, 0.0, 0.0])              # fits the words, not the objects
        clutter = hit(2, [0.10, 0.10, 0.10])         # fits everything equally: desk clutter
        out = apply_contrast([clutter, fits], self.probe, self.others)
        self.assertEqual([h["id"] for h in out], ["1"])
        self.assertEqual(out[0]["match"], "strong")

    def test_below_the_floor_is_dropped(self):
        weak = hit(3, [CONTRAST_MIN * 0.9, 0.0, 0.0])
        self.assertEqual(apply_contrast([weak], self.probe, self.others), [])

    def test_far_below_the_best_is_dropped(self):
        best = hit(1, [0.08, 0.0, 0.0])
        far = hit(2, [0.08 - CONTRAST_SPREAD * 2, 0.0, 0.0])
        near = hit(3, [0.08 - CONTRAST_SPREAD / 2, 0.0, 0.0])
        out = apply_contrast([far, near, best], self.probe, self.others)
        self.assertEqual([h["id"] for h in out], ["1", "3"])

    def test_no_hits_no_results(self):
        self.assertEqual(apply_contrast([], self.probe, self.others), [])


if __name__ == "__main__":
    unittest.main()
