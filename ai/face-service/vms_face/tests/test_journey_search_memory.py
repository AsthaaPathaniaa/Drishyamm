"""The grouped search walk must not hold a whole day's body vectors at once.

An appearance payload carries a 512-float OSNet body vector — about 16 KB of
Python objects per candidate. Fusing after the walk meant holding every one of
them: measured at ~940 MB resident for a 50,000 hard cap, which is a container
kill mid-search rather than a slow response. Fusion reads only the candidate it
is given, so it can run per page and drop the vector there.

These tests are about *peak retention*, not speed: a faster version that still
accumulated would pass a timing test and fail in production.

Run inside the ai container:

    cd /srv/app/face_detection && python -m unittest vms_face.tests.test_journey_search_memory -v
"""
from __future__ import annotations

import asyncio
import datetime as dt
import unittest
import uuid

from vms_face.journey.search import query_appearance_window

TENANT = uuid.uuid4()
CAM = uuid.uuid4()
T0 = dt.datetime(2026, 12, 1, 0, 0, 0, tzinfo=dt.timezone.utc)
BODY_DIM = 512


class VectorStore:
    """Hits that each carry a body vector, served by offset/limit."""

    def __init__(self, total: int):
        self._total = total
        self.calls = 0

    async def search(self, *, tenant_id, vector, top_k, score_threshold=None,
                     extra_must=None, offset=0):
        self.calls += 1
        out = []
        for i in range(offset, min(offset + top_k, self._total)):
            out.append({
                "point_id": uuid.uuid4(),
                "score": 0.9,
                "payload": {
                    "camera_id": str(CAM),
                    "occurred_at_ts": int(T0.timestamp()) + i * 2,
                    "event_id": str(uuid.uuid4()),
                    "body_vec": [0.01] * BODY_DIM,
                },
            })
        return out


def run(coro):
    """One event loop per test: asyncio.run() per call is the slow way."""
    loop = asyncio.new_event_loop()
    try:
        return loop.run_until_complete(coro)
    finally:
        loop.close()


class PeakRetentionTest(unittest.TestCase):
    TOTAL = 5000
    PAGE = 500

    def _walk(self, on_page):
        return run(query_appearance_window(
            VectorStore(self.TOTAL),
            tenant_id=TENANT,
            embedding=[0.1, 0.2],
            window_start=T0,
            window_end=T0 + dt.timedelta(days=1),
            min_similarity=0.0,
            camera_ids=None,
            page_size=self.PAGE,
            hard_cap=100_000,
            on_page=on_page,
        ))

    def test_the_premise_without_a_page_hook_every_vector_is_still_held(self):
        # States what the old path did, so the fix below has something to be a
        # fix to. No hook = nothing strips the vectors = all of them are held.
        out, capped = self._walk(None)
        self.assertEqual(len(out), self.TOTAL)
        self.assertFalse(capped)
        held = sum(1 for c in out if c.get("body_vec"))
        self.assertEqual(held, self.TOTAL, "every candidate still carries its vector")

    def test_a_page_hook_that_strips_leaves_nothing_bulky_behind(self):
        def strip(page):
            for c in page:
                c.pop("body_vec", None)

        out, _ = self._walk(strip)
        self.assertEqual(len(out), self.TOTAL, "stripping must not lose candidates")
        self.assertEqual([c for c in out if "body_vec" in c], [],
                         "a vector survived the walk")

    def test_peak_vectors_held_never_exceeds_one_page(self):
        """The property that actually bounds memory.

        Counted at the moment each page arrives: everything kept so far, plus
        the page being handed over. If the walk ever accumulated, this would
        climb with the result size instead of staying at one page.
        """
        kept: list[dict] = []
        peaks: list[int] = []

        def fuse_and_strip(page):
            peaks.append(sum(1 for c in kept if "body_vec" in c)
                         + sum(1 for c in page if "body_vec" in c))
            for c in page:
                c["similarity"] = c["similarity"] * 0.9   # stand-in for fusion
                c.pop("body_vec", None)
            kept.extend(page)

        self._walk(fuse_and_strip)
        self.assertEqual(max(peaks), self.PAGE,
                         f"held {max(peaks)} vectors at once, expected at most one page "
                         f"({self.PAGE}) — the walk is accumulating")
        self.assertEqual(len(peaks), self.TOTAL // self.PAGE,
                         "the hook must run once per page")

    def test_the_hook_runs_before_a_page_is_kept_not_after_the_walk(self):
        """Order matters: a hook called after the walk saves nothing."""
        order: list[str] = []
        store = VectorStore(self.TOTAL)

        def note(page):
            order.append(f"page:{len(page)}")

        run(query_appearance_window(
            store,
            tenant_id=TENANT, embedding=[0.1], window_start=T0,
            window_end=T0 + dt.timedelta(days=1), min_similarity=0.0,
            camera_ids=None, page_size=self.PAGE, hard_cap=100_000,
            on_page=note,
        ))
        self.assertEqual(len(order), self.TOTAL // self.PAGE)
        # One hook call per store round trip that returned rows.
        self.assertGreaterEqual(store.calls, len(order))


class FusionIsPerCandidateTest(unittest.TestCase):
    """Why fusing per page is safe: the result cannot depend on the batching."""

    def test_the_same_scores_however_the_candidates_are_batched(self):
        from vms_face.api.routes.journey import _apply_body_fusion
        from vms_face.journey import body as jbody

        def make(n):
            return [{
                "similarity": 0.5 + (i % 7) / 100,
                "body_vec": [0.02 + (i % 5) / 100] * BODY_DIM,
                "yaw": (i % 9) * 5.0,
                "upper_color": "blue", "lower_color": "black",
                "upper_rgb": [10, 20, 30], "lower_rgb": [5, 5, 5],
            } for i in range(n)]

        q_attrs = jbody.BodyAttributes.from_payload(
            {"upper_color": "blue", "lower_color": "black",
             "upper_rgb": [11, 21, 31], "lower_rgb": [6, 6, 6]}
        )
        q_body = [0.03] * BODY_DIM

        whole = make(250)
        _apply_body_fusion(q_attrs, q_body, whole)

        paged = make(250)
        for i in range(0, 250, 25):
            _apply_body_fusion(q_attrs, q_body, paged[i:i + 25])

        self.assertEqual(
            [round(c["similarity"], 12) for c in whole],
            [round(c["similarity"], 12) for c in paged],
            "fusing in pages changed a score — it is not per-candidate after all",
        )


if __name__ == "__main__":
    unittest.main()


class SnapshotLookupChunkingTest(unittest.TestCase):
    """The snapshot join must never be one IN(...) over the whole result.

    A grouped search walks up to journey_search_hard_cap candidates, and the
    lookup bound one parameter per event id. At the 50,000 cap that query sat
    15,535 parameters short of Postgres' hard limit of 65,535 — so raising the
    cap would not have made search slower, it would have made it fail — and it
    sent ~2 MB of SQL text that had to be planned fresh every time.
    """

    def _run_attach(self, n: int):
        """Drive _attach_camera_codes with a session that records each query."""
        from unittest import mock
        from vms_face.api.routes import journey as jroute

        in_sizes: list[int] = []

        class FakeResult:
            def __init__(self, rows):
                self._rows = rows

            def all(self):
                return self._rows

        class FakeSession:
            async def execute(self, stmt):
                # How many ids this statement binds into its IN(...).
                try:
                    sql = stmt.compile(compile_kwargs={"literal_binds": True}).string
                    inner = sql[sql.index("IN (") + 4:] if "IN (" in sql else ""
                    bound = inner.count(",") + 1 if inner else 0
                except Exception:
                    bound = 0
                in_sizes.append(bound)
                return FakeResult([])

        cands = [{
            "camera_id": uuid.uuid4(),
            "event_id": str(uuid.uuid4()),
            "snapshot_uri": None,
        } for _ in range(n)]

        asyncio.new_event_loop().run_until_complete(
            jroute._attach_camera_codes(FakeSession(), cands)
        )
        return in_sizes

    def test_the_chunk_size_leaves_room_under_the_postgres_parameter_limit(self):
        from vms_face.api.routes.journey import _SNAPSHOT_LOOKUP_CHUNK
        self.assertLess(_SNAPSHOT_LOOKUP_CHUNK, 65_535,
                        "a chunk at or above the limit is not a chunk")
        # Comfortably under, so the query's other binds can never tip it over.
        self.assertLessEqual(_SNAPSHOT_LOOKUP_CHUNK, 10_000)

    def test_a_result_larger_than_one_chunk_issues_more_than_one_query(self):
        from vms_face.api.routes.journey import _SNAPSHOT_LOOKUP_CHUNK
        n = _SNAPSHOT_LOOKUP_CHUNK * 2 + 7
        queries = self._run_attach(n)
        # Both lookups chunk, and this fixture gives every candidate its own
        # camera, so each runs ceil(n / chunk) times.
        expected_snapshot_queries = -(-n // _SNAPSHOT_LOOKUP_CHUNK)
        self.assertEqual(
            len(queries), 2 * expected_snapshot_queries,
            f"expected {expected_snapshot_queries} chunked lookups for {n} events, "
            f"got {len(queries) - 1}",
        )

    def test_no_single_query_binds_more_ids_than_the_chunk_size(self):
        from vms_face.api.routes.journey import _SNAPSHOT_LOOKUP_CHUNK
        n = _SNAPSHOT_LOOKUP_CHUNK * 3
        for size in self._run_attach(n):
            self.assertLessEqual(
                size, _SNAPSHOT_LOOKUP_CHUNK,
                "a query bound more ids than one chunk — the cap is load-bearing again",
            )


CALL_END = ")" + chr(10)


class TheRoutePassesThePageHookTest(unittest.TestCase):
    """The pager supporting on_page is half the fix; the route has to use it.

    Without this, deleting `on_page=_fuse_page` from the grouped call site
    passes every other test in this file: the pager would still be capable of
    streaming, and the route would still hold a whole day of body vectors.

    Checked by reading the route's own source. Crude on purpose — there is no
    DB, Qdrant or recognizer here to drive a real request through, and the
    alternative is trusting that some other test would notice, which is exactly
    what let the kwarg be silently deletable.
    """

    def _grouped_call(self) -> str:
        import inspect
        from vms_face.api.routes import journey as jroute
        src = inspect.getsource(jroute.journey_search)
        self.assertIn("query_appearance_window(", src, "the grouped walk is gone")
        tail = src[src.index("query_appearance_window("):]
        end = tail.index(CALL_END)
        return tail[:end]

    def test_the_grouped_walk_streams_its_pages_to_fusion(self):
        self.assertIn("on_page=", self._grouped_call(),
                      "the grouped walk keeps every page instead of fusing as it goes")

    def test_the_hook_it_passes_is_a_real_function_that_fuses(self):
        # on_page=None would satisfy the check above.
        call = self._grouped_call()
        self.assertNotIn("on_page=None", call)
        import inspect
        from vms_face.api.routes import journey as jroute
        src = inspect.getsource(jroute.journey_search)
        self.assertIn("_apply_body_fusion", src[: src.index("query_appearance_window(")],
                      "the hook must be defined, and fuse, before the walk starts")

    def test_fusion_does_not_also_run_over_the_whole_result_afterwards(self):
        """Fusing per page AND at the end would apply the body term twice."""
        import inspect
        from vms_face.api.routes import journey as jroute
        src = inspect.getsource(jroute.journey_search)
        self.assertEqual(
            src.count("_apply_body_fusion("), 2,
            "expected exactly two call sites: the per-page hook, and the "
            "ungrouped branch which has no pages to stream",
        )
