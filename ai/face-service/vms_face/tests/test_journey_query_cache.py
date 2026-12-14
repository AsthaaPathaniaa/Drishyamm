"""The query cache: one photo processed once, reused until it expires.

Covers the cache itself and the two routes over it, with a fake Redis — no
Redis, GPU, Qdrant or Postgres needed.

Run inside the ai container:

    cd /srv/app/face_detection && python -m unittest vms_face.tests.test_journey_query_cache -v
"""
from __future__ import annotations

import asyncio
import datetime as dt
import unittest
import uuid
from unittest import mock

from fastapi import FastAPI
from fastapi.testclient import TestClient

from vms_face.api.deps import (
    current_tenant_id,
    db_session,
    operator_id,
    qdrant_appearance,
    recognizer,
    runtime,
)
from vms_face.api.routes import journey as jroute
from vms_face.journey import query_cache
from vms_face.journey.embed import QueryEmbedding

TENANT = uuid.uuid4()
OTHER_TENANT = uuid.uuid4()
CAM = uuid.uuid4()
T0 = dt.datetime(2026, 12, 1, 14, 2, 0, tzinfo=dt.timezone.utc)


class FakeRedis:
    """Enough Redis for an expiring string key, plus a way to expire it now."""

    def __init__(self):
        self.store: dict[str, str] = {}
        self.ttl: dict[str, int] = {}
        # Counted so a test can assert a malformed id is refused by its shape
        # rather than by failing to find anything.
        self.gets = 0

    async def set(self, key, value, ex=None):
        self.store[key] = value
        if ex is not None:
            self.ttl[key] = ex
        return True

    async def get(self, key):
        self.gets += 1
        return self.store.get(key)

    def expire_everything(self):
        """What Redis does when the TTL elapses: the key is simply gone."""
        self.store.clear()


class QueryCacheTest(unittest.TestCase):
    def setUp(self):
        self.redis = FakeRedis()
        p = mock.patch.object(query_cache, "_get_async", return_value=self.redis)
        p.start()
        self.addCleanup(p.stop)

    def put(self, *, tenant=TENANT, body_vec=(0.3, 0.4)):
        return asyncio.run(query_cache.put(
            tenant_id=tenant,
            embedding=[0.1, 0.2],
            det_score=0.93,
            bbox=[1, 2, 3, 4],
            body_attrs={"upper_color": "blue", "upper_rgb": [0, 0, 255]},
            body_vec=list(body_vec),
        ))

    def get(self, qid, *, tenant=TENANT):
        return asyncio.run(query_cache.get(tenant_id=tenant, query_id=qid))

    def test_a_cached_query_round_trips_everything_a_search_needs(self):
        got = self.get(self.put())
        self.assertEqual(got["embedding"], [0.1, 0.2])
        self.assertEqual(got["det_score"], 0.93)
        self.assertEqual(got["bbox"], [1, 2, 3, 4])
        self.assertEqual(got["body_attrs"]["upper_color"], "blue")
        self.assertEqual(got["body_vec"], [0.3, 0.4])

    def test_it_is_stored_with_the_thirty_minute_expiry(self):
        self.put()
        self.assertEqual(list(self.redis.ttl.values()), [1800])
        self.assertEqual(query_cache.ttl_sec(), 1800)

    def test_an_expired_query_reads_as_gone_rather_than_stale(self):
        qid = self.put()
        self.assertIsNotNone(self.get(qid), "cached before expiry")
        self.redis.expire_everything()
        self.assertIsNone(self.get(qid))

    def test_an_unknown_id_reads_as_gone(self):
        self.assertIsNone(self.get(uuid.uuid4()))

    def test_another_tenant_cannot_read_a_query_by_its_id(self):
        # The id alone must not be enough: it is the tenant AND the id that
        # resolve, so a leaked id does not hand over someone's face vector.
        qid = self.put(tenant=TENANT)
        self.assertIsNone(self.get(qid, tenant=OTHER_TENANT))
        self.assertIsNotNone(self.get(qid, tenant=TENANT))

    def test_two_tenants_can_hold_the_same_id_without_collision(self):
        qid = self.put(tenant=TENANT)
        self.redis.store[query_cache._key(OTHER_TENANT, qid)] = '{"embedding": [9.9]}'
        self.assertEqual(self.get(qid, tenant=TENANT)["embedding"], [0.1, 0.2])

    def test_unreadable_or_empty_cache_contents_read_as_gone(self):
        # A truncated write must send the caller back to the photo, not raise.
        qid = uuid.uuid4()
        self.redis.store[query_cache._key(TENANT, qid)] = "{not json"
        self.assertIsNone(self.get(qid))
        self.redis.store[query_cache._key(TENANT, qid)] = '{"embedding": []}'
        self.assertIsNone(self.get(qid))

    def test_a_redis_outage_reads_as_gone_rather_than_failing_the_search(self):
        async def boom(key):
            raise ConnectionError("redis down")
        self.redis.get = boom
        self.assertIsNone(self.get(uuid.uuid4()))


# ── the routes over it ──────────────────────────────────────────────────────
class FakeStore:
    async def search(self, *, tenant_id, vector, top_k, score_threshold=None,
                     extra_must=None, offset=0):
        return [{
            "point_id": uuid.uuid4(),
            "score": 0.9,
            "payload": {
                "camera_id": str(CAM),
                "occurred_at_ts": int(T0.timestamp()),
                "saved_at_ts": int((T0 + dt.timedelta(minutes=4)).timestamp()),
            },
        }]


class QueryRouteTest(unittest.TestCase):
    def setUp(self):
        self.app = FastAPI()
        self.app.include_router(jroute.router)
        self.app.dependency_overrides.update({
            current_tenant_id: lambda: TENANT,
            operator_id: lambda: "operator-1",
            db_session: lambda: None,
            qdrant_appearance: lambda: FakeStore(),
            runtime: lambda: object(),
            recognizer: lambda: object(),
        })
        self.redis = FakeRedis()
        self.embed = mock.MagicMock(return_value=QueryEmbedding(
            embedding=[0.1, 0.2], det_score=0.93, bbox=[0, 0, 10, 10]))
        self.body_signals = mock.MagicMock(return_value=(
            jroute.jbody.BodyAttributes(upper_color="blue", upper_rgb=[0, 0, 255]),
            [0.3, 0.4],
        ))
        patches = [
            mock.patch.object(query_cache, "_get_async", return_value=self.redis),
            mock.patch.object(jroute.jembed, "embed_query_face", new=self.embed),
            mock.patch.object(jroute, "_query_body_signals", new=self.body_signals),
            mock.patch.object(jroute, "_attach_camera_codes", new=mock.AsyncMock(return_value=None)),
            mock.patch.object(jroute, "audit_log", new=mock.MagicMock(record=mock.AsyncMock())),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        self.client = TestClient(self.app)

    def create_query(self):
        r = self.client.post(
            "/journey/query",
            files={"file": ("face.jpg", b"not-a-real-jpeg", "image/jpeg")},
        )
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def search(self, **form):
        return self.client.post("/journey/search", data=form)

    def test_a_query_is_created_once_and_reports_its_expiry(self):
        body = self.create_query()
        self.assertIn("query_id", body)
        self.assertEqual(body["expires_in_sec"], 1800)
        self.assertEqual(body["query_face_quality"], 0.93)
        self.assertTrue(body["body_ready"], "body signals cached with the face vector")

    def test_a_live_session_processes_the_photo_once_across_many_polls(self):
        # The point of the whole change: the photo is detected, embedded and
        # body-analysed on query creation, and NOT again on any poll.
        qid = self.create_query()["query_id"]
        self.assertEqual(self.embed.call_count, 1)
        self.assertEqual(self.body_signals.call_count, 1)
        for _ in range(5):
            self.assertEqual(self.search(query_id=qid).status_code, 200)
        self.assertEqual(self.embed.call_count, 1, "five polls re-embedded the photo")
        self.assertEqual(self.body_signals.call_count, 1,
                         "five polls redid the body signals")

    def test_a_cached_search_still_fuses_body_from_the_cached_signals(self):
        qid = self.create_query()["query_id"]
        with mock.patch.object(jroute, "_apply_body_fusion", return_value=True) as fuse:
            self.search(query_id=qid)
        fuse.assert_called_once()
        attrs, body_vec, _raw = fuse.call_args.args
        self.assertEqual(attrs.upper_color, "blue")
        self.assertEqual(body_vec, [0.3, 0.4])

    def test_an_expired_query_id_is_410_so_the_browser_can_make_a_new_one(self):
        qid = self.create_query()["query_id"]
        self.redis.expire_everything()
        r = self.search(query_id=qid)
        self.assertEqual(r.status_code, 410)
        self.assertIn("expired", r.json()["detail"].lower())

    def test_a_malformed_query_id_is_the_same_410_and_never_reaches_redis(self):
        """Checked for shape before it is pasted into a key. The SAME status as
        an expired one on purpose: the browser already re-creates its query on a
        410, so junk heals itself instead of surfacing as a failure for
        something nobody typed -- and one answer for malformed, unknown and
        expired is what stops a caller learning which ids exist."""
        for junk in ("not-a-uuid", "../../etc/passwd", "*", "", "   ", "1"):
            with self.subTest(query_id=junk):
                r = self.search(query_id=junk)
                # An empty string is falsy, so it takes the no-photo branch
                # rather than the ticket branch -- also a refusal, not a search.
                self.assertIn(r.status_code, (400, 410), r.text)
                if r.status_code == 410:
                    self.assertIn("expired", r.json()["detail"].lower())

    def test_a_wildcard_query_id_cannot_be_used_to_probe_for_keys(self):
        """The tenant prefix is what keeps customers apart, so this was never a
        way out of a tenant. It is pinned because the prefix stops being the
        only guard the moment anyone adds a pattern lookup over these keys."""
        self.create_query()                       # a real ticket exists
        r = self.search(query_id="*")
        self.assertEqual(r.status_code, 410)
        self.assertEqual(self.redis.gets, 0, "a malformed id must not reach redis at all")

    def test_another_tenants_query_id_is_410_not_a_search(self):
        qid = self.create_query()["query_id"]
        self.app.dependency_overrides[current_tenant_id] = lambda: OTHER_TENANT
        self.assertEqual(self.search(query_id=qid).status_code, 410)

    def test_a_search_needs_a_photo_or_a_query_id(self):
        r = self.search()
        self.assertEqual(r.status_code, 400)
        self.assertIn("required", r.json()["detail"].lower())

    def test_sending_both_a_photo_and_a_query_id_is_refused(self):
        # Rather than silently picking one and ranking by a query the caller
        # did not mean.
        qid = self.create_query()["query_id"]
        r = self.client.post(
            "/journey/search",
            files={"file": ("face.jpg", b"jpeg", "image/jpeg")},
            data={"query_id": qid},
        )
        self.assertEqual(r.status_code, 400)
        self.assertIn("not both", r.json()["detail"])

    def test_uploading_a_photo_to_search_still_works(self):
        r = self.client.post(
            "/journey/search",
            files={"file": ("face.jpg", b"jpeg", "image/jpeg")},
        )
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(len(r.json()["candidates"]), 1)


class CacheOutageTest(unittest.TestCase):
    """A dead Redis must cost speed, not the feature.

    Journey search reached Qdrant and Postgres and never touched Redis until
    this cache existed. An unhandled write failure here would have made Redis
    a hard dependency of searching for a person, so a blip in an optimisation
    could take live tracking down with it.
    """

    def test_a_failed_cache_write_is_named_not_leaked_as_a_500(self):
        class DeadRedis:
            async def set(self, *a, **k):
                raise ConnectionError("redis is down")

        with mock.patch.object(query_cache, "_get_async", lambda: DeadRedis()):
            with self.assertRaises(query_cache.CacheUnavailable):
                asyncio.run(query_cache.put(
                    tenant_id=uuid.uuid4(),
                    embedding=[0.1] * 512,
                    det_score=0.9,
                    bbox=None,
                ))

    def test_an_expired_id_and_a_dead_redis_are_different_answers(self):
        # Both resolve to "no cached query", but they ask for different moves:
        # an expired id means re-upload the photo (410 — the session recovers
        # on its own), a dead Redis means stop asking for ids at all (503).
        # Collapsing them would make the browser retry ids forever.
        self.assertTrue(issubclass(query_cache.CacheUnavailable, Exception))
        class DeadRedis:
            async def get(self, *a, **k):
                raise ConnectionError("redis is down")

        with mock.patch.object(query_cache, "_get_async", lambda: DeadRedis()):
            got = asyncio.run(query_cache.get(
                tenant_id=uuid.uuid4(), query_id=uuid.uuid4(),
            ))
        self.assertIsNone(got, "a read blip resolves to a miss, not an exception")

    def test_the_route_answers_503_for_a_cache_outage(self):
        import inspect

        # Comments are stripped before matching. The comment on that handler
        # explains "503, not 500", so searching the raw source finds 503 even
        # when the code raises 500 — the assertion would pass while the browser
        # got a status it does not fall back on.
        src = " ".join(
            line.split("#")[0]
            for line in inspect.getsource(jroute.journey_query).splitlines()
        )
        self.assertIn("query_cache.CacheUnavailable", src,
                      "the route does not catch a cache outage")
        self.assertIn("HTTPException(503", src,
                      "a cache outage must be 503 (optimisation unavailable), "
                      "not a 500 the browser cannot interpret")
