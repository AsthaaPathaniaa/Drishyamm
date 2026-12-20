"""Adding a person: the category sticks, a flag needs a reason, and a name
that is already taken stops the upload instead of merging two people.

The defect these pin is the quiet one. `POST /upload` used to find-or-create by
name, so uploading a photo of a second Priya Sharma enrolled her face into the
FIRST Priya Sharma's gallery -- after which the cameras answered with the wrong
person's identity and nothing anywhere said so. The bulk form had a milder
version of the same problem: the category it asked for was stored beside the
archive and never reached the people it created, so a ZIP uploaded as
"Students" produced a hundred people filed as "not set".

Pure logic plus source-text checks. No Postgres, Redis, Qdrant or GPU.

Run inside the ai container:

    cd /srv/app/face_detection && python -m unittest vms_face.tests.test_person_intake -v
"""
from __future__ import annotations

import pathlib
import unittest

from vms_face.domain.enums import PersonRole, WatchLevel
from vms_face.services.person_intake import (
    NOTE_REQUIRED_MESSAGE,
    clean_note,
    needs_note,
    parse_role,
    parse_watch_level,
)

_ROOT = pathlib.Path(__file__).resolve().parents[1]
_LEGACY = _ROOT / "api" / "routes" / "legacy.py"
_PERSONS = _ROOT / "api" / "routes" / "persons.py"


class CategoryTests(unittest.TestCase):
    def test_every_real_category_is_accepted(self):
        for value in ("student", "staff", "faculty", "security", "visitor", "unknown"):
            self.assertEqual(parse_role(value), PersonRole(value), value)

    def test_nothing_sent_means_leave_the_default(self):
        # None and "" are not a choice of "unknown"; they are the absence of a
        # choice, and the route -- not this helper -- decides the default.
        self.assertIsNone(parse_role(None))
        self.assertIsNone(parse_role(""))
        self.assertIsNone(parse_role("   "))

    def test_case_and_padding_do_not_change_the_answer(self):
        self.assertEqual(parse_role("  Staff "), PersonRole.STAFF)

    def test_a_typo_is_refused_rather_than_defaulted(self):
        # The whole point. `role=staf` quietly becoming `unknown` is a form
        # that looks like it worked; the mistake surfaces months later when
        # somebody searches for staff and this person is not among them.
        with self.assertRaises(ValueError) as caught:
            parse_role("staf")
        self.assertIn("staf", str(caught.exception))
        self.assertIn("staff", str(caught.exception))

    def test_blacklist_is_not_a_category_any_more(self):
        # It used to be one, which is why flagging a member of staff erased
        # that they were staff. Accepting it here would reopen that.
        with self.assertRaises(ValueError) as caught:
            parse_role("blacklist")
        self.assertIn("watch level", str(caught.exception))

    def test_the_allowed_list_in_the_error_never_offers_blacklist(self):
        with self.assertRaises(ValueError) as caught:
            parse_role("nonsense")
        self.assertNotIn("blacklist", str(caught.exception))


class WatchLevelTests(unittest.TestCase):
    def test_the_three_levels_are_read(self):
        for value in ("none", "watchlist", "blacklist"):
            self.assertEqual(parse_watch_level(value), WatchLevel(value), value)

    def test_nothing_sent_means_leave_the_level_alone(self):
        self.assertIsNone(parse_watch_level(None))
        self.assertIsNone(parse_watch_level(""))

    def test_an_unreadable_level_is_refused_not_quietly_dropped(self):
        # A request asking for a level we cannot parse must not fall back to
        # "none": the operator would be looking at a person they believe is
        # flagged and who is not.
        with self.assertRaises(ValueError):
            parse_watch_level("blaklist")


class ReasonTests(unittest.TestCase):
    def test_a_level_without_a_reason_is_refused(self):
        for level in (WatchLevel.WATCHLIST, WatchLevel.BLACKLIST):
            with self.assertRaises(ValueError) as caught:
                clean_note(level, "   ")
            self.assertEqual(str(caught.exception), NOTE_REQUIRED_MESSAGE)

    def test_a_level_with_a_reason_keeps_it_trimmed(self):
        self.assertEqual(clean_note(WatchLevel.WATCHLIST, "  seen at gate 3 "), "seen at gate 3")

    def test_no_level_means_no_reason_is_stored(self):
        # Not "the reason is optional" -- the reason is dropped. Text left
        # beside an un-flagged person reads as an accusation nothing is acting
        # on, and nobody would know to go and remove it.
        self.assertIsNone(clean_note(WatchLevel.NONE, "typed then thought better of it"))
        self.assertIsNone(clean_note(None, "anything"))

    def test_needs_note_matches_which_levels_alarm(self):
        self.assertFalse(needs_note(None))
        self.assertFalse(needs_note(WatchLevel.NONE))
        self.assertTrue(needs_note(WatchLevel.WATCHLIST))
        self.assertTrue(needs_note(WatchLevel.BLACKLIST))

    def test_the_wording_is_the_same_one_the_edit_screen_uses(self):
        # The same refusal must not read differently depending on which screen
        # provoked it; PATCH /persons/{id} raises this sentence too.
        self.assertIn(NOTE_REQUIRED_MESSAGE, _PERSONS.read_text(encoding="utf-8"))


class UploadRouteTests(unittest.TestCase):
    """Source-text checks on the route itself: these are about wiring, which
    is exactly where a correct helper gets used wrongly."""

    def setUp(self):
        self.src = _LEGACY.read_text(encoding="utf-8")

    def test_upload_no_longer_finds_a_person_by_name(self):
        # The merge path is gone: nothing in this file may attach an uploaded
        # photo to a person found by name without the operator saying so.
        self.assertNotIn("person = rows.scalar_one_or_none()", self.src)

    def test_a_taken_name_answers_409_with_a_code_the_page_can_branch_on(self):
        self.assertIn("PERSON_NAME_TAKEN", self.src)
        self.assertIn("allow_duplicate_name", self.src)

    def test_two_people_of_one_name_no_longer_raise(self):
        # scalar_one_or_none() raises MultipleResultsFound when an account
        # already holds two people of the same name, which reached the
        # operator as a 500 with nothing to act on.
        self.assertIn("rows.scalars().first()", self.src)

    def test_the_bulk_route_takes_a_category_and_no_level(self):
        dataset = self.src.split('@router.post("/upload-dataset")', 1)[1]
        self.assertIn("role: str | None = Form(None)", dataset)
        # One dropdown must not be able to flag a hundred people at once.
        self.assertNotIn("watch_level: str | None = Form(None)", dataset)

    def test_a_bulk_category_only_applies_to_people_it_creates(self):
        self.assertIn("role: PersonRole = PersonRole.UNKNOWN", self.src)
        self.assertIn("role=new_role", self.src)

    def test_setting_a_level_while_adding_records_who_did_it(self):
        self.assertIn("watch_set_by=actor", self.src)
        self.assertIn('action="create_person"', self.src)


if __name__ == "__main__":
    unittest.main()
