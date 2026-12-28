"""Which end of a long journey GET /journey/map throws away.

A journey is capped at `limit` detection events. The cap used to be applied
after ordering oldest-first, so the events it dropped were the most RECENT
ones -- and "last seen", the headline the journey page leads with, was then a
fact about the middle of the day rather than about now.

These tests pin the rule: order newest-first, cap, then read the survivors
forward in time again.

Pure functions and a SQL statement; no GPU, Qdrant, Redis or Postgres needed.

Run inside the ai container:

    cd /srv/app/face_detection && python -m unittest vms_face.tests.test_journey_event_cap -v
"""
from __future__ import annotations

import datetime as dt
import unittest
import uuid

from sqlalchemy import select

from vms_face.api.routes.journey import (
    _event_columns,
    _events_to_stops,
    _iso,
    _latest_first,
    _oldest_first,
    _summary,
)
from vms_face.domain.models import DetectionEvent

MONITOR_ID = "04b149863bc7441cafee03b7"
T0 = dt.datetime(2026, 12, 21, 9, 0, 0, tzinfo=dt.timezone.utc)


def _event(minutes: int, *, camera_id: str = MONITOR_ID) -> dict:
    """One detection event, `minutes` into the day."""
    return {
        "event_id": str(uuid.uuid4()),
        "camera_id": camera_id,
        "camera_code": camera_id,
        "camera_name": None,
        "location": None,
        "zone": None,
        "kind": "match",
        "track_id": "t1",
        "snapshot_uri": None,
        "occurred_at": T0 + dt.timedelta(minutes=minutes),
    }


def _as_the_database_would(events: list[dict], *, limit: int) -> list[dict]:
    """What the route gets back, without a database.

    `_latest_first` is the ORDER BY and the LIMIT; Postgres applies them in
    that order, so this sorts newest-first and slices, exactly as the capped
    query does. `_oldest_first` is then the route's own step.
    """
    newest_first = sorted(events, key=lambda e: e["occurred_at"], reverse=True)
    return _oldest_first(newest_first[:limit])


class CapOrderingTest(unittest.TestCase):
    def test_the_capped_query_orders_newest_first(self):
        """The fix, in the one place it has to be true: the SQL."""
        sql = str(_latest_first(_event_columns(), limit=400))
        self.assertIn("ORDER BY detection_events.occurred_at DESC", sql)
        self.assertIn("LIMIT", sql)

    def test_the_cap_is_applied_to_the_ordering_not_before_it(self):
        """A LIMIT before an ORDER BY would cap an arbitrary 400 rows."""
        sql = str(_latest_first(select(DetectionEvent), limit=5))
        self.assertLess(
            sql.index("ORDER BY"),
            sql.index("LIMIT"),
            "the rows must be ordered before the cap chooses which to keep",
        )

    def test_the_survivors_are_read_forward_in_time(self):
        """Everything downstream walks the journey forward."""
        events = [_event(m) for m in (30, 0, 10, 20)]
        restored = _oldest_first(events)
        self.assertEqual(
            [e["occurred_at"] for e in restored],
            [T0 + dt.timedelta(minutes=m) for m in (0, 10, 20, 30)],
        )


class CappedJourneyTest(unittest.TestCase):
    """A journey with more events than the cap allows."""

    def setUp(self):
        # Six hours of sightings, one a minute: far more than the cap below.
        self.all_events = [_event(m) for m in range(0, 360)]
        self.latest = self.all_events[-1]

    def test_a_capped_journey_keeps_its_latest_event(self):
        kept = _as_the_database_would(self.all_events, limit=100)

        self.assertEqual(len(kept), 100)
        self.assertEqual(
            kept[-1]["event_id"],
            self.latest["event_id"],
            "the most recent sighting must survive the cap -- it is what the page leads with",
        )
        self.assertEqual(
            kept[0]["occurred_at"],
            T0 + dt.timedelta(minutes=260),
            "what the cap drops is the start of the window",
        )

    def test_last_seen_is_true_on_a_capped_journey(self):
        """The symptom this fixes, stated as the operator reads it."""
        kept = _as_the_database_would(self.all_events, limit=100)
        stops = _events_to_stops(kept)
        summary = _summary(stops, event_count=len(kept), subject=None, search_ms=0.0)

        self.assertEqual(
            summary["last_seen_at"],
            _iso(self.latest["occurred_at"]),
            "the journey must end where the person actually was last seen",
        )

    def test_an_uncapped_journey_is_unchanged(self):
        """The cap must not reorder or drop anything it does not have to."""
        kept = _as_the_database_would(self.all_events, limit=1000)

        self.assertEqual(len(kept), len(self.all_events))
        self.assertEqual(
            [e["event_id"] for e in kept],
            [e["event_id"] for e in self.all_events],
        )


if __name__ == "__main__":
    unittest.main()
