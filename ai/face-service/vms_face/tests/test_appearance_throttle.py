"""The appearance-log throttle: a person standing still stops filling the index.

The headline test replays a clip of someone standing in view for an hour and
counts the rows the search index would take. Pure logic plus a fake Redis — no
Redis, GPU, Qdrant or Postgres needed.

Run inside the ai container:

    cd /srv/app/face_detection && python -m unittest vms_face.tests.test_appearance_throttle -v
"""
from __future__ import annotations

import asyncio
import json
import inspect
import re
import unittest
import uuid
from unittest import mock

from vms_face.config import settings
from vms_face.services import appearance_throttle as throttle

TENANT = uuid.uuid4()
CAM = uuid.uuid4()
TRACK = "t00000001"
T0 = 1_800_000_000.0          # a fixed epoch second; the clock is ours, not now()

REVERIFY_SEC = 12.0           # identity_latch_reverify_sec: the cadence that caused this


class FakeRedis:
    def __init__(self):
        self.store: dict[str, str] = {}
        self.ttl: dict[str, int] = {}

    async def get(self, key):
        return self.store.get(key)

    async def set(self, key, value, ex=None):
        self.store[key] = value
        if ex is not None:
            self.ttl[key] = ex
        return True


class ThrottleBase(unittest.TestCase):
    def setUp(self):
        # The throttle ships OFF (it is irreversible, so it is opted into per
        # environment). A test of its rules therefore has to turn it on rather
        # than inherit the default — and should, because a rule test that only
        # passes while the feature happens to be on by default is pinning the
        # default, not the rule.
        patch = mock.patch.object(settings, "appearance_throttle_enabled", True)
        patch.start()
        self.addCleanup(patch.stop)
        self.redis = FakeRedis()
        # One loop per test, not one per call: the replays below put thousands
        # of candidates through, and a fresh asyncio.run() each time costs more
        # than the code under test.
        self.loop = asyncio.new_event_loop()
        self.addCleanup(self.loop.close)

    def decide(self, *, ts, quality=0.5, identified=True, track=TRACK, person=None):
        return self.loop.run_until_complete(throttle.decide(
            self.redis, tenant_id=TENANT, camera_id=CAM, track_id=track,
            quality_score=quality, occurred_at_ts=ts, identified=identified,
            person_id=person,
        ))

    def mark(self, *, ts, quality=0.5, track=TRACK, person=None):
        self.loop.run_until_complete(throttle.mark_written(
            self.redis, tenant_id=TENANT, camera_id=CAM, track_id=track,
            quality_score=quality, occurred_at_ts=ts, person_id=person,
        ))

    def offer(self, *, ts, quality=0.5, identified=True, track=TRACK, person=None):
        """One candidate through the real sequence: decide, then mark if written."""
        d = self.decide(ts=ts, quality=quality, identified=identified, track=track,
                        person=person)
        if d.write:
            self.mark(ts=ts, quality=quality, track=track, person=person)
        return d


class StandingStillTest(ThrottleBase):
    """The case that prompted the change: one person, one camera, not moving."""

    def replay(self, *, hours=1.0, quality=0.5, identified=True):
        """A latch re-check every 12 s for `hours`, at steady crop quality."""
        ticks = int(hours * 3600 / REVERIFY_SEC)
        written = 0
        reasons: dict[str, int] = {}
        for i in range(ticks):
            d = self.offer(ts=T0 + i * REVERIFY_SEC, quality=quality, identified=identified)
            reasons[d.reason] = reasons.get(d.reason, 0) + 1
            written += 1 if d.write else 0
        return ticks, written, reasons

    def test_an_hour_of_standing_still_drops_from_300_rows_to_20(self):
        offered, written, reasons = self.replay(hours=1.0)
        self.assertEqual(offered, 300, "an hour of 12 s re-checks")
        # The first record, then one per interval across the 3,588 s the ticks
        # actually span (the last tick is at 3,588, not 3,600).
        span = (300 - 1) * REVERIFY_SEC
        self.assertEqual(written, 1 + int(span // settings.appearance_min_interval_sec))
        self.assertEqual(written, 20)
        self.assertEqual(reasons["first"], 1)
        self.assertEqual(reasons["throttled"], 280)

    def test_a_full_day_lands_near_500_rows_instead_of_7200(self):
        # The number in the brief: ~7,200 rows a day for one stationary person.
        offered, written, _ = self.replay(hours=24.0)
        self.assertEqual(offered, 7200)
        self.assertLess(written, 500)
        self.assertGreater(written, 400)

    def test_the_stay_still_has_interior_points_through_the_whole_hour(self):
        # Throttling must not reduce a long stay to its first record: the stay's
        # end time comes from its last row, so one row would make an hour-long
        # presence read as an instant.
        kept = []
        for i in range(300):
            ts = T0 + i * REVERIFY_SEC
            if self.offer(ts=ts).write:
                kept.append(ts)
        self.assertGreaterEqual(kept[-1] - kept[0], 3400,
                                "rows must span the hour, not cluster at the start")
        gaps = [b - a for a, b in zip(kept, kept[1:])]
        self.assertTrue(all(g <= settings.appearance_min_interval_sec + REVERIFY_SEC for g in gaps),
                        f"no gap wider than the interval plus one tick: {max(gaps)}")

    def test_every_throttled_gap_stays_under_the_gap_a_throttled_site_must_set(self):
        """The pair that has to hold ONCE THE THROTTLE IS ON: a stationary
        track's own regular writes must not be reported as breaks.

        Deliberately not read against the shipped journey_block_break_gap_sec,
        which is 60 because the throttle ships disabled. Enabling the throttle
        means raising that gap in the same change -- config_notes() and /healthz
        say so, and test_settings_consistency pins that warning. So the number
        asserted here is the one such a site would set, not today's default:
        reading the default would make this test pass or fail for a reason that
        has nothing to do with the throttle."""
        throttled_site_gap = settings.appearance_min_interval_sec + 60
        kept = [T0 + i * REVERIFY_SEC for i in range(300)
                if self.offer(ts=T0 + i * REVERIFY_SEC).write]
        widest = max(b - a for a, b in zip(kept, kept[1:]))
        self.assertLess(widest, throttled_site_gap,
                        "a throttled gap would be counted as a break")
        # And the premise worth stating out loud: today's default would NOT
        # survive the throttle, which is exactly why turning it on is a two-part
        # change rather than one switch.
        self.assertGreater(widest, settings.journey_block_break_gap_sec,
                           "if this ever passes, the default gap already clears "
                           "the throttle and the warning is redundant")


class RulesTest(ThrottleBase):
    def test_a_tracks_first_record_is_always_written(self):
        self.assertEqual(self.decide(ts=T0).reason, "first")

    def test_a_second_record_moments_later_is_throttled(self):
        self.offer(ts=T0)
        d = self.decide(ts=T0 + REVERIFY_SEC)
        self.assertFalse(d.write)
        self.assertEqual(d.reason, "throttled")

    def test_the_interval_earns_a_record(self):
        self.offer(ts=T0)
        interval = settings.appearance_min_interval_sec
        self.assertFalse(self.decide(ts=T0 + interval - 1).write)
        d = self.decide(ts=T0 + interval)
        self.assertTrue(d.write)
        self.assertEqual(d.reason, "interval")

    def test_a_better_crop_earns_a_record_inside_the_interval(self):
        self.offer(ts=T0, quality=0.50)
        jump = settings.appearance_quality_jump
        self.assertFalse(self.decide(ts=T0 + 10, quality=0.50 + jump / 2).write)
        d = self.decide(ts=T0 + 10, quality=0.50 + jump)
        self.assertTrue(d.write)
        self.assertEqual(d.reason, "quality_jump")

    def test_quality_is_measured_against_the_best_already_indexed(self):
        # Quality bouncing 0.50 / 0.62 / 0.50 / 0.62 must buy ONE extra row, not
        # one per upswing. Comparing against the previous record instead of the
        # best indexed would write on every rise.
        self.offer(ts=T0, quality=0.50)
        writes = 0
        for i, q in enumerate([0.62, 0.50, 0.62, 0.50, 0.62]):
            if self.offer(ts=T0 + (i + 1) * REVERIFY_SEC, quality=q).write:
                writes += 1
        self.assertEqual(writes, 1, "only the first genuine improvement is indexed")

    def test_a_steadily_improving_crop_keeps_earning_records(self):
        # The flip side: real improvement must not be suppressed by the same rule.
        self.offer(ts=T0, quality=0.30)
        writes = 0
        for i, q in enumerate([0.40, 0.50, 0.60, 0.70]):
            if self.offer(ts=T0 + (i + 1) * REVERIFY_SEC, quality=q).write:
                writes += 1
        self.assertEqual(writes, 4)

    def test_the_stored_quality_is_the_best_indexed_not_the_last_indexed(self):
        # A sharp crop is indexed first, then the interval rule indexes a poor
        # one (quality is not a condition of the interval rule). A mediocre crop
        # after that is NOT an improvement on what a search can already find —
        # but it would look like one if the state kept only the latest quality.
        interval = settings.appearance_min_interval_sec
        self.offer(ts=T0, quality=0.90)
        d = self.offer(ts=T0 + interval, quality=0.40)
        self.assertEqual(d.reason, "interval", "the interval ignores quality")
        self.assertFalse(
            self.decide(ts=T0 + interval + 10, quality=0.55).write,
            "0.55 beats the last crop but not the 0.90 already indexed",
        )
        # And a crop that genuinely beats the best still earns its row.
        self.assertTrue(self.decide(ts=T0 + interval + 10, quality=1.00).write)

    def test_an_unidentified_track_is_never_throttled(self):
        # An unknown face is what someone searches for later; its rows are the
        # only trail it leaves.
        for i in range(20):
            d = self.offer(ts=T0 + i * REVERIFY_SEC, identified=False)
            self.assertTrue(d.write)
            self.assertEqual(d.reason, "unidentified")

    def test_a_candidate_with_no_track_is_never_throttled(self):
        self.assertTrue(self.decide(ts=T0, track=None).write)

    def test_tracks_are_throttled_independently(self):
        self.offer(ts=T0, track="t1")
        self.assertEqual(self.decide(ts=T0 + 1, track="t1").reason, "throttled")
        self.assertEqual(self.decide(ts=T0 + 1, track="t2").reason, "first",
                         "a second person must not inherit the first one's throttle")

    def test_a_missing_quality_score_does_not_crash_or_force_writes(self):
        self.offer(ts=T0, quality=None)
        self.assertFalse(self.decide(ts=T0 + 1, quality=None).write)
        self.assertFalse(self.decide(ts=T0 + 1, quality=0.9).write,
                         "no indexed quality to improve on, so only the interval applies")


class FailureModeTest(ThrottleBase):
    def test_the_switch_turns_the_throttle_off_completely(self):
        self.offer(ts=T0)
        with mock.patch.object(settings, "appearance_throttle_enabled", False):
            for i in range(20):
                d = self.decide(ts=T0 + i)
                self.assertTrue(d.write)
                self.assertEqual(d.reason, "throttle_off")

    def test_a_redis_outage_writes_rather_than_losing_the_record(self):
        # Fails open: an extra row costs storage, a missing one costs evidence.
        async def boom(key):
            raise ConnectionError("redis down")
        self.redis.get = boom
        self.assertTrue(self.decide(ts=T0).write)

    def test_unreadable_state_is_treated_as_a_first_record(self):
        self.redis.store[throttle._key(TENANT, CAM, TRACK)] = "{not json"
        self.assertTrue(self.decide(ts=T0).write)

    def test_state_expires_so_a_recycled_track_id_is_not_throttled(self):
        self.mark(ts=T0)
        self.assertEqual(list(self.redis.ttl.values()),
                         [2 * settings.appearance_min_interval_sec])
        self.redis.store.clear()          # what Redis does at the TTL
        self.assertEqual(self.decide(ts=T0 + 1).reason, "first")

    def test_a_failed_upsert_does_not_start_the_interval(self):
        # decide() and mark_written() are separate for this: the worker marks
        # only after the row lands, so a Qdrant failure retries on the next
        # candidate instead of waiting out the interval.
        self.assertTrue(self.decide(ts=T0).write)     # nothing marked
        self.assertEqual(self.decide(ts=T0 + 1).reason, "first")

class IdentityChangeTest(ThrottleBase):
    """The throttle is irreversible, so it must never drop the record that shows
    the latch changing its mind about who a track is.

    That record is not about describing the stay — it is the evidence of a
    mis-latch. A row not written cannot be recovered, and a thinner index is
    also thinner proof of the mistake.
    """

    P_A = uuid.uuid4()
    P_B = uuid.uuid4()

    def test_an_identity_flip_writes_even_deep_inside_the_throttled_interval(self):
        self.offer(ts=1000.0, person=self.P_A)
        # One second later, well inside appearance_min_interval_sec, same crop
        # quality — so neither the interval nor the quality rule would fire.
        plain = self.decide(ts=1001.0, person=self.P_A)
        self.assertFalse(plain.write, "premise: this candidate is throttled")

        flipped = self.decide(ts=1001.0, person=self.P_B)
        self.assertTrue(flipped.write, "the identity changed and the row was dropped")
        self.assertEqual(flipped.reason, "identity_changed")

    def test_the_same_identity_is_still_throttled(self):
        # The counter-case: the rule must not become "always write".
        self.offer(ts=1000.0, person=self.P_A)
        d = self.decide(ts=1001.0, person=self.P_A)
        self.assertFalse(d.write)
        self.assertEqual(d.reason, "throttled")

    def test_flipping_back_and_forth_keeps_writing(self):
        # A latch oscillating between two people is the worst case to go
        # unrecorded; every flip is a row.
        self.offer(ts=1000.0, person=self.P_A)
        reasons = []
        for i, pid in enumerate([self.P_B, self.P_A, self.P_B], start=1):
            d = self.offer(ts=1000.0 + i, person=pid)
            reasons.append(d.reason)
        self.assertEqual(reasons, ["identity_changed"] * 3)

    def test_state_written_before_this_rule_existed_does_not_cause_a_write_storm(self):
        """Deploy safety: old Redis state has no pid.

        Treating "unknown" as "changed" would make every live track on every
        camera write once the moment this ships — the exact flood the throttle
        exists to prevent, caused by the throttle.
        """
        self.loop.run_until_complete(self.redis.set(
            throttle._key(TENANT, CAM, TRACK),
            json.dumps({"ts": 1000.0, "q": 0.5}),      # no "pid"
            ex=600,
        ))
        d = self.decide(ts=1001.0, person=self.P_A)
        self.assertFalse(d.write, "unknown previous identity must not read as a change")
        self.assertEqual(d.reason, "throttled")

    def test_a_candidate_with_no_identity_is_unaffected(self):
        # An unidentified track was never throttled; that stays true.
        d = self.decide(ts=1001.0, identified=False, person=None)
        self.assertTrue(d.write)
        self.assertEqual(d.reason, "unidentified")

    def test_the_identity_is_stored_so_the_next_candidate_can_compare(self):
        self.offer(ts=1000.0, person=self.P_A)
        raw = self.loop.run_until_complete(self.redis.get(throttle._key(TENANT, CAM, TRACK)))
        self.assertEqual(json.loads(raw).get("pid"), str(self.P_A))

    def test_a_flip_on_one_track_does_not_unthrottle_another(self):
        other = "t99999999"
        self.offer(ts=1000.0, person=self.P_A, track=TRACK)
        self.offer(ts=1000.0, person=self.P_A, track=other)
        self.assertTrue(self.decide(ts=1001.0, person=self.P_B, track=TRACK).write)
        self.assertFalse(self.decide(ts=1001.0, person=self.P_A, track=other).write)



class MetricDescribesWhatItEmitsTest(unittest.TestCase):
    """The throttle's own comment tells an operator to watch
    vms_appearance_write_decisions_total by reason for a day before switching
    the throttle on. A help line that omits a reason the code emits is worse
    than no list at all: the absent one reads as impossible, and the one that
    was absent -- identity_changed -- is the audit-trail case."""

    def test_every_reason_decide_can_return_is_named_in_the_help_line(self):
        from vms_face.core import metrics
        help_text = metrics.APPEARANCE_WRITE_DECISIONS._documentation
        # Read off decide()'s source rather than retyped here, so a new reason
        # fails this test instead of quietly joining the ones nobody lists.
        src = inspect.getsource(throttle.decide)
        emitted = set(re.findall(r'Decision\(\s*(?:True|False)\s*,\s*"([a-z_]+)"', src))
        self.assertTrue(emitted, "premise: decide() returns named reasons")
        missing = sorted(r for r in emitted if r not in help_text)
        self.assertEqual(missing, [], f"emitted but not described: {missing}")

    def test_identity_changed_specifically(self):
        # The one that was missing. Named on its own so the reason it matters
        # survives a future refactor of the test above.
        from vms_face.core import metrics
        self.assertIn("identity_changed", metrics.APPEARANCE_WRITE_DECISIONS._documentation)
