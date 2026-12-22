"""Watch level: a flagged person keeps their category, and alerts get a volume.

Before this, one field did two jobs. `role` said who someone was AND whether
the system should alarm on them, so the only way to flag a member of staff was
to stop recording that they were staff. Every alert was critical, so a person
you wanted to keep an eye on raised the same alarm as a person banned from the
site.

These tests pin the two rules that follow from splitting them:

  * a sighting alerts when the LEVEL is set, whatever the category -- and the
    category is untouched by the decision;
  * an alert that already exists is loud or quiet according to its level, and
    an alert with no level at all stays critical, because every alert raised
    before levels existed was a blacklist hit.

Pure logic plus source-text checks. No Postgres, Redis, Qdrant or GPU.

Run inside the ai container:

    cd /srv/app/face_detection && python -m unittest vms_face.tests.test_watch_level -v
"""
from __future__ import annotations

import pathlib
import re
import unittest

from vms_face.domain.enums import (
    EventKind,
    PersonRole,
    WatchLevel,
    alert_watch_level,
    raises_alert,
    watch_severity,
)

_ROOT = pathlib.Path(__file__).resolve().parents[1]
_MATCH_WORKER = _ROOT / "workers" / "match_worker.py"
_FORWARDER = _ROOT / "infra" / "alert_backend_forwarder.py"
_PERSONNEL = _ROOT / "api" / "routes" / "personnel.py"
_MIGRATION = _ROOT / "alembic" / "versions" / "0010_watch_level.py"


class TestTheSplitItself(unittest.TestCase):
    """Category and watch level are genuinely two fields now."""

    def test_security_is_a_category(self):
        # The category that was missing: guards were being filed as "staff" or
        # left unknown, which is why the chapter asked for it.
        self.assertIn("security", [r.value for r in PersonRole])

    def test_blacklist_role_is_kept_so_old_rows_still_parse(self):
        # Removing it would make every pre-migration row and every stored
        # payload fail to load, which is a far worse outage than a dead value.
        self.assertIn("blacklist", [r.value for r in PersonRole])

    def test_the_three_levels_and_nothing_else(self):
        self.assertEqual(
            ["none", "watchlist", "blacklist"], [w.value for w in WatchLevel]
        )


class TestWhenASightingAlerts(unittest.TestCase):
    """raises_alert: the recognition-time decision."""

    def test_a_level_alerts_whatever_the_category(self):
        for role in PersonRole:
            for level in (WatchLevel.WATCHLIST, WatchLevel.BLACKLIST):
                with self.subTest(role=role, level=level):
                    self.assertTrue(raises_alert(level))

    def test_no_level_does_not_alert(self):
        self.assertFalse(raises_alert(WatchLevel.NONE))
        self.assertFalse(raises_alert("none"))

    def test_the_premise_a_staff_member_can_be_watched(self):
        # The test that says why this work exists. Before the split, this
        # combination could not be expressed: setting the alarm meant setting
        # role = blacklist, and "staff" was gone.
        person_role, level = PersonRole.STAFF, WatchLevel.WATCHLIST
        self.assertTrue(raises_alert(level))
        self.assertIs(person_role, PersonRole.STAFF)

    def test_an_unreadable_level_does_not_alarm(self):
        # The column is NOT NULL, so an unreadable value means a bug. The safe
        # failure for a *recognition* is a quiet record: an alarm nobody can
        # account for is worse than a missing one, and the miss is visible in
        # the person's own row.
        for junk in (None, "", "blacklisted", 7, object()):
            with self.subTest(junk=junk):
                self.assertFalse(raises_alert(junk))


class TestHowLoudAnExistingAlertIs(unittest.TestCase):
    """watch_severity / alert_watch_level: the forwarding-time decision."""

    def test_watchlist_is_a_warning_blacklist_is_critical(self):
        self.assertEqual("warning", watch_severity(WatchLevel.WATCHLIST))
        self.assertEqual("critical", watch_severity(WatchLevel.BLACKLIST))

    def test_an_alert_with_no_level_stays_critical(self):
        # Alerts raised before this change carry no level, and every one of
        # them was a blacklist hit. Reading them as warnings would silently
        # downgrade the entire alert history.
        for missing in (None, "", "none", WatchLevel.NONE, "garbage", 0):
            with self.subTest(missing=missing):
                self.assertEqual("critical", watch_severity(missing))
                self.assertIs(WatchLevel.BLACKLIST, alert_watch_level(missing))

    def test_the_two_defaults_point_opposite_ways_on_purpose(self):
        # Same input, two answers, and both are right: nothing should alarm
        # because of an unreadable level, but an alert that already exists
        # must not get quieter because of one.
        self.assertFalse(raises_alert(None))
        self.assertEqual("critical", watch_severity(None))


class TestTheForwardedAlert(unittest.TestCase):
    """What the backend -- and therefore the phone push -- actually receives."""

    def setUp(self):
        from vms_face.infra.alert_backend_forwarder import _build_body, _severity_of

        self._build = _build_body
        self._sev = _severity_of

    def _alert(self, level):
        p = {
            "kind": "alert",
            "camera_code": "cam-01",
            "person_name": "Ravi Kumar",
            "person_id": "p-1",
            "watch_level": level,
        }
        return self._build(p, "user-1", "person.alert", self._sev(p, "critical"))

    def test_a_watchlist_hit_arrives_as_a_warning_named_watchlist(self):
        body = self._alert("watchlist")
        self.assertEqual("warning", body["severity"])
        self.assertEqual("watchlist", body["payload"]["watchLevel"])
        self.assertEqual("watchlist", body["payload"]["role"])

    def test_a_blacklist_hit_is_still_critical(self):
        body = self._alert("blacklist")
        self.assertEqual("critical", body["severity"])
        self.assertEqual("blacklist", body["payload"]["watchLevel"])

    def test_an_old_alert_with_no_level_is_unchanged(self):
        # The regression that would be invisible until someone walked in: a
        # legacy alert must look exactly as it did before this change.
        body = self._alert(None)
        self.assertEqual("critical", body["severity"])
        self.assertEqual("blacklist", body["payload"]["role"])

    def test_an_unrecognised_face_has_no_level(self):
        p = {"kind": "unknown", "camera_code": "cam-01"}
        body = self._build(p, "user-1", "person.unknown", self._sev(p, "warning"))
        self.assertEqual("warning", body["severity"])
        self.assertIsNone(body["payload"]["role"])
        self.assertIsNone(body["payload"]["watchLevel"])

    def test_the_reason_never_leaves_the_service(self):
        # watch_note is written for an operator looking at a person's record.
        # It must not ride out to a push notification or an email.
        body = self._alert("watchlist")
        self.assertNotIn("watch_note", repr(body))
        self.assertNotIn("watchNote", repr(body))


class TestTheWorkerReadsTheLevel(unittest.TestCase):
    """Source checks: the worker is too heavy to import without Qdrant."""

    def setUp(self):
        self.src = _MATCH_WORKER.read_text(encoding="utf-8")

    def test_the_kind_decision_asks_the_level(self):
        self.assertRegex(self.src, r"raises_alert\(watch_level\)")

    def test_the_legacy_role_still_alerts(self):
        # A database restored from an older backup arrives with role=blacklist
        # and no level. Dropping this would disarm those people silently.
        self.assertRegex(
            self.src, r"raises_alert\(watch_level\)\s*or\s*role == PersonRole\.BLACKLIST"
        )

    def test_the_saved_event_keeps_the_level_it_was_raised_at(self):
        self.assertIn('event_extra["watch_level"]', self.src)
        self.assertIn("extra=event_extra,", self.src)

    def test_the_saved_event_does_not_mutate_the_candidate(self):
        # The appearance row reads candidate.extra too. Writing the level into
        # it in place would put it on a record that is not an event.
        self.assertIn("event_extra = dict(candidate.extra or {})", self.src)
        self.assertNotIn('candidate.extra["watch_level"]', self.src)

    def test_the_published_alert_carries_the_level(self):
        self.assertIn('"watch_level": (', self.src)

    def test_nothing_alerts_the_moment_a_level_is_saved(self):
        # The chapter is explicit: someone already on camera should alert at
        # the next re-check, not through a new push path bolted onto saving.
        self.assertNotIn("on_watch_level_changed", self.src)
        self.assertNotIn("notify_watch_level", self.src)


class TestThePersonnelRoute(unittest.TestCase):
    def setUp(self):
        self.src = _PERSONNEL.read_text(encoding="utf-8")

    def test_needs_review_counts_the_level(self):
        self.assertIn("Person.watch_level != WatchLevel.NONE", self.src)

    def test_status_reads_the_level(self):
        self.assertIn("raises_alert(person.watch_level)", self.src)

    def test_the_list_exposes_the_level_but_not_the_reason(self):
        self.assertIn('"watch_level": WatchLevel(', self.src)
        self.assertNotIn('"watch_note"', self.src)


class TestTheMigration(unittest.TestCase):
    """Read as text: running it needs a Postgres this machine does not have."""

    def setUp(self):
        self.src = _MIGRATION.read_text(encoding="utf-8")

    def test_it_follows_the_current_head(self):
        self.assertIn('down_revision: Union[str, None] = "0009_investigate_speech"', self.src)

    def test_it_adds_every_column(self):
        for col in ("watch_level", "watch_note", "watch_set_by", "watch_set_at", "name_changed_at"):
            with self.subTest(col=col):
                self.assertRegex(self.src, rf'add_column\(\s*"persons",\s*\n?\s*sa\.Column\(\s*\n?\s*"{col}"')

    def test_the_level_column_cannot_be_null_and_defaults_to_none(self):
        # The Column(...) for watch_level, not the ENUM(name="watch_level")
        # declaration above it.
        block = re.search(
            r'sa\.Column\(\s*"watch_level",(.*?)\n\s*\),', self.src, re.S
        )
        self.assertIsNotNone(block, "no add_column for watch_level")
        self.assertIn("nullable=False", block.group(1))
        self.assertIn('server_default="none"', block.group(1))

    def test_it_adds_the_security_category(self):
        self.assertIn("ALTER TYPE person_role ADD VALUE IF NOT EXISTS 'security'", self.src)

    def test_flagged_people_move_to_the_level_and_get_their_category_back(self):
        up = self.src.split("def upgrade", 1)[1].split("def downgrade", 1)[0]
        move = re.sub(r"\s+", " ", up.split("UPDATE persons", 1)[1].split('"""', 1)[0])
        self.assertIn("SET watch_level = 'blacklist'", move)
        self.assertIn("role = 'unknown'", move)
        self.assertIn("WHERE role = 'blacklist'", move)

    def test_a_migrated_row_says_no_reason_was_recorded(self):
        # Not a blank. A blank reads as "someone decided no reason was needed".
        self.assertIn('MIGRATED_NOTE = "Migrated: no reason recorded"', self.src)

    def test_the_migration_does_not_invent_who_set_the_level(self):
        up = self.src.split("def upgrade", 1)[1].split("def downgrade", 1)[0]
        self.assertNotIn("watch_set_by =", up)
        self.assertNotIn("watch_set_at =", up)

    def test_downgrade_restores_the_role_before_dropping_the_column(self):
        # The order is the whole safety of it: drop first and every blacklisted
        # person in the database is silently disarmed.
        down = self.src.split("def downgrade", 1)[1]
        restore = down.index("SET role = 'blacklist'")
        drop = down.index('drop_column("persons", "watch_level")')
        self.assertLess(restore, drop)


class TestEventKindsAreUnchanged(unittest.TestCase):
    def test_alert_and_match_still_mean_what_they_meant(self):
        # This change moves which sightings become ALERTs. It must not change
        # the vocabulary everything downstream switches on.
        self.assertEqual("alert", EventKind.ALERT.value)
        self.assertEqual("match", EventKind.MATCH.value)


if __name__ == "__main__":
    unittest.main(verbosity=2)
