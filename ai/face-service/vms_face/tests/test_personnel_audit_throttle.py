"""One audit row per distinct search per minute, not one per refresh.

Find a person re-runs its search every 5 seconds, and a paged list re-reads
each of its pages on the same tick. Every one of those reads used to write an
audit row — ~720 an hour from a page nobody is touching. That is an evidence
problem before it is a storage one: a log in which a genuine lookup is one row
among a hundred thousand identical ones cannot answer who looked a person up.

The rule has to hold in both directions, and the second one is the dangerous
half: a search that writes NO row is a search nobody can prove happened. So
every test here that pins "quieter" has a sibling pinning "never lost".

Run inside the ai container:

    cd /srv/app/face_detection && python -m unittest vms_face.tests.test_personnel_audit_throttle -v
"""
from __future__ import annotations

import asyncio
import unittest
import uuid
from unittest import mock

from vms_face.config import settings
from vms_face.services import audit_throttle

TENANT = uuid.uuid4()
OTHER_TENANT = uuid.uuid4()
ACTOR = "user:7"


class FakeRedis:
    """Enough of redis-py for SET NX EX, plus a clock we control."""

    def __init__(self):
        self.store: dict[str, tuple[str, float]] = {}
        self.now = 1_800_000_000.0
        self.sets = 0

    def _expired(self, key) -> bool:
        entry = self.store.get(key)
        return entry is not None and entry[1] <= self.now

    async def set(self, key, value, nx=False, ex=None):
        self.sets += 1
        if self._expired(key):
            del self.store[key]
        if nx and key in self.store:
            return None                      # what redis-py returns when NX refuses
        self.store[key] = (value, self.now + (ex if ex is not None else 10**9))
        return True

    def tick(self, seconds):
        self.now += seconds


class BrokenRedis:
    """Redis is down, or the connection pool is exhausted."""

    async def set(self, *a, **kw):
        raise ConnectionError("Error 111 connecting to redis:6379. Connection refused.")


def run(coro):
    return asyncio.run(coro)


def ask(redis, **over):
    params = {"q": "ravi", "role": None, "active_only": True}
    params.update(over.pop("params", {}))
    return run(audit_throttle.should_record(
        redis,
        actor=over.pop("actor", ACTOR),
        tenant_id=over.pop("tenant_id", TENANT),
        action="personnel_search",
        params=params,
    ))


class AuditThrottleTests(unittest.TestCase):
    def setUp(self):
        patch = mock.patch.object(settings, "audit_search_dedupe_sec", 60)
        patch.start()
        self.addCleanup(patch.stop)
        self.redis = FakeRedis()

    # ── quieter ─────────────────────────────────────────────────────────────

    def test_repeat_searches_inside_the_window_write_one_entry(self):
        # The page's own 5-second refresh, for a minute.
        decisions = [ask(self.redis) for _ in range(12)]
        self.assertEqual(decisions[0], True)
        self.assertEqual(sum(1 for d in decisions if d), 1, "an idle page wrote more than one row a minute")

    def test_an_idle_page_writes_at_most_one_entry_a_minute(self):
        # An hour of a forgotten tab: 720 reads at the real refresh rate.
        written = 0
        for _ in range(720):
            if ask(self.redis):
                written += 1
            self.redis.tick(5)
        # 3600s / 60s window. Before this, the same hour wrote 720.
        self.assertEqual(written, 60)

    def test_a_paged_list_is_still_one_search(self):
        # 120 people loaded is three requests on every refresh tick. Paging is
        # asking for more of ONE answer, so the route leaves limit/offset out
        # of the identity — a minute of that page writes one row, not three.
        written = 0
        for _ in range(12):
            for _page in range(3):
                if ask(self.redis):
                    written += 1
        self.assertEqual(written, 1)

    def test_paging_would_triple_the_rows_if_it_counted(self):
        # Why the exclusion above is a decision and not an oversight: had the
        # page number been part of the search, the same idle minute writes one
        # row per page. This is the behaviour the route must NOT have...
        written = 0
        for _ in range(12):
            for offset in (0, 50, 100):
                if ask(self.redis, params={"offset": offset}):
                    written += 1
        self.assertEqual(written, 3)

    def test_the_route_does_not_put_paging_in_the_search_identity(self):
        # ...and this is the route actually not having it. The fault would be a
        # quiet one — three rows a minute instead of one still looks like a
        # working throttle — so it is pinned rather than left to review.
        #
        # Read as TEXT, not imported: this assertion is about one dict in one
        # function, and importing the route would drag in FastAPI, SQLAlchemy
        # and the whole model layer to look at it.
        import pathlib

        src = (pathlib.Path(__file__).resolve().parents[1]
               / "api" / "routes" / "personnel.py").read_text(encoding="utf-8")
        self.assertIn("audit_throttle.should_record", src, "the route no longer throttles its audit writes")
        identity = src.split("audit_throttle.should_record", 1)[1].split("if audited", 1)[0]
        self.assertIn('"q"', identity)
        self.assertIn('"role"', identity)
        self.assertNotIn('"offset"', identity)
        self.assertNotIn('"limit"', identity)

    # ── never lost ──────────────────────────────────────────────────────────

    def test_a_different_search_writes_its_own_entry_immediately(self):
        self.assertTrue(ask(self.redis))                                  # "ravi"
        self.assertTrue(ask(self.redis, params={"q": "ravina"}))          # a different name
        self.assertTrue(ask(self.redis, params={"role": "staff"}))        # a different filter
        self.assertTrue(ask(self.redis, params={"active_only": False}))   # a different scope
        # ...and each of those is then its own window.
        self.assertFalse(ask(self.redis, params={"q": "ravina"}))

    def test_the_window_reopens_when_it_expires(self):
        self.assertTrue(ask(self.redis))
        self.redis.tick(59)
        self.assertFalse(ask(self.redis))
        self.redis.tick(2)
        self.assertTrue(ask(self.redis), "a search an hour later must still be recorded")

    def test_another_user_and_another_tenant_are_not_the_same_search(self):
        self.assertTrue(ask(self.redis))
        # Who searched is the question an audit log is read to answer, so a
        # colleague running the identical search must leave their own row.
        self.assertTrue(ask(self.redis, actor="user:9"))
        # The same operator id in another organisation is another person.
        self.assertTrue(ask(self.redis, tenant_id=OTHER_TENANT))

    def test_with_redis_down_the_entry_is_still_written(self):
        # Fails OPEN. A duplicate row is noise; a missing row is a real search
        # that left no trace, and no later inspection can tell it from a search
        # that never happened.
        broken = BrokenRedis()
        self.assertTrue(ask(broken))
        self.assertTrue(ask(broken))
        self.assertTrue(ask(broken))

    def test_with_no_redis_client_at_all_the_entry_is_still_written(self):
        self.assertTrue(ask(None))

    def test_a_window_of_zero_switches_the_throttle_off(self):
        with mock.patch.object(settings, "audit_search_dedupe_sec", 0):
            self.assertTrue(ask(self.redis))
            self.assertTrue(ask(self.redis))
            self.assertEqual(self.redis.sets, 0, "a disabled throttle should not touch Redis")

    # ── the key itself ──────────────────────────────────────────────────────

    def test_the_key_carries_no_searched_name(self):
        # `q` is somebody's name and a Redis key is readable by anyone who can
        # run KEYS on the instance, which in a shared deployment is not only
        # the people entitled to know who is being searched for.
        key = audit_throttle.dedupe_key(
            actor=ACTOR, tenant_id=TENANT, action="personnel_search",
            params={"q": "Ravi Kumar", "role": None, "active_only": True},
        )
        self.assertNotIn("Ravi", key)
        self.assertNotIn("Kumar", key)
        # ...and the same name still produces the same key, or the window
        # would never close.
        same = audit_throttle.dedupe_key(
            actor=ACTOR, tenant_id=TENANT, action="personnel_search",
            params={"q": "Ravi Kumar", "role": None, "active_only": True},
        )
        self.assertEqual(key, same)

    def test_the_same_search_built_in_a_different_order_is_one_search(self):
        a = audit_throttle.dedupe_key(
            actor=ACTOR, tenant_id=TENANT, action="personnel_search",
            params={"q": "ravi", "role": "staff", "active_only": True},
        )
        b = audit_throttle.dedupe_key(
            actor=ACTOR, tenant_id=TENANT, action="personnel_search",
            params={"active_only": True, "role": "staff", "q": "ravi"},
        )
        self.assertEqual(a, b)

    def test_a_uuid_or_enum_in_the_params_does_not_raise(self):
        key = audit_throttle.dedupe_key(
            actor=ACTOR, tenant_id=TENANT, action="personnel_search",
            params={"person_id": uuid.uuid4(), "role": None},
        )
        self.assertTrue(key.startswith("vms:audit:search:"))

    def test_the_claim_is_atomic(self):
        # SET NX EX in one round trip, not GET then SET: two workers serving two
        # refreshes of the same page at the same moment must not both decide
        # they are first.
        seen = {}

        class RecordingRedis(FakeRedis):
            async def set(self, key, value, nx=False, ex=None):
                seen["nx"], seen["ex"] = nx, ex
                return await super().set(key, value, nx=nx, ex=ex)

        ask(RecordingRedis())
        self.assertTrue(seen["nx"])
        self.assertEqual(seen["ex"], 60)


if __name__ == "__main__":
    unittest.main()
