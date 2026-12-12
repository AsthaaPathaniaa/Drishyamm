"""POST /journey/search: the grouped response, and the ungrouped one staying put.

The ungrouped shape is a contract the SPA's live mode already speaks, so the
first test here pins its exact key set: adding `group` must not add a field to
it, rename one, or drop one.

Run inside the ai container:

    cd /srv/app/face_detection && python -m unittest vms_face.tests.test_journey_search_group -v
"""
from __future__ import annotations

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
from vms_face.journey.embed import QueryEmbedding

TENANT = uuid.uuid4()
CAM = uuid.uuid4()
T0 = dt.datetime(2026, 12, 1, 9, 0, 0, tzinfo=dt.timezone.utc)

# The response shape live mode reads today. Pinned, not derived from the model,
# so a change to the model is what breaks the test.
UNGROUPED_KEYS = {
    "query_face_quality", "candidates", "window_start", "window_end",
    "total_matched", "body_used",
}


class FakeStore:
    """A day of hits on one camera, served by offset/limit."""

    def __init__(self, total: int):
        self._total = total

    async def search(self, *, tenant_id, vector, top_k, score_threshold=None,
                     extra_must=None, offset=0):
        out = []
        for i in range(offset, min(offset + top_k, self._total)):
            # 600 s apart → every hit is its own stay on a 300 s gap, so block
            # count is predictable from hit count.
            out.append({
                "point_id": uuid.uuid4(),
                "score": 0.9,
                "payload": {
                    "camera_id": str(CAM),
                    "occurred_at_ts": int((T0 + dt.timedelta(seconds=600 * i)).timestamp()),
                    "snapshot_uri": f"s3://crop/{i}.jpg",
                },
            })
        return out


class SearchGroupTest(unittest.TestCase):
    def setUp(self):
        self.app = FastAPI()
        self.app.include_router(jroute.router)
        self.store = FakeStore(5)
        self.app.dependency_overrides.update({
            current_tenant_id: lambda: TENANT,
            operator_id: lambda: "operator-1",
            db_session: lambda: None,
            qdrant_appearance: lambda: self.store,
            runtime: lambda: object(),
            recognizer: lambda: object(),
        })
        # The photo path itself is not under test: no real face decode here.
        patches = [
            mock.patch.object(jroute.jembed, "embed_query_face",
                              return_value=QueryEmbedding(embedding=[0.1, 0.2], det_score=0.93,
                                                          bbox=[0, 0, 10, 10])),
            mock.patch.object(jroute, "_attach_camera_codes", new=mock.AsyncMock(return_value=None)),
            # The per-photo half (decode + OSNet) and the per-candidate half,
            # both stubbed. Patched by the names the route really calls: this
            # used to patch _fuse_body, which the grouped path stopped calling
            # when fusion moved into the page walk — leaving the test green
            # while the real request ran unstubbed fusion.
            mock.patch.object(jroute, "_query_body_signals",
                              return_value=(jroute.jbody.BodyAttributes(), None)),
            mock.patch.object(jroute, "_apply_body_fusion", return_value=False),
            mock.patch.object(jroute, "audit_log", new=mock.MagicMock(record=mock.AsyncMock())),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        self.client = TestClient(self.app)

    def post(self, **form):
        return self.client.post(
            "/journey/search",
            files={"file": ("face.jpg", b"not-a-real-jpeg", "image/jpeg")},
            data=form,
        )

    # ── the old response ────────────────────────────────────────────────────
    def test_without_group_the_response_is_exactly_todays_shape(self):
        r = self.post()
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(set(body), UNGROUPED_KEYS)
        self.assertEqual(len(body["candidates"]), 5)
        self.assertEqual(body["total_matched"], 5)
        # No grouping fields leak into the flat response.
        for leaked in ("blocks", "capped", "total_blocks", "page"):
            self.assertNotIn(leaked, body)

    def test_group_false_is_the_same_as_not_asking(self):
        self.assertEqual(set(self.post(group="false").json()), UNGROUPED_KEYS)

    # ── the grouped response ───────────────────────────────────────────────
    def test_group_true_returns_blocks_with_a_capped_flag(self):
        body = self.post(group="true", gap_sec=300).json()
        self.assertIn("blocks", body)
        self.assertEqual(body["total_blocks"], 5, "600 s apart on a 300 s gap = 5 stays")
        self.assertEqual(len(body["blocks"]), 5)
        self.assertEqual(body["page"], 1)
        self.assertFalse(body["capped"], "five hits is not a truncated day")
        self.assertEqual(body["gap_sec"], 300)
        b = body["blocks"][0]
        for field in ("first_snapshot_uri", "last_snapshot_uri", "best_snapshot_uri",
                      "candidate_count", "breaks", "started_at", "ended_at"):
            self.assertIn(field, b)

    def test_a_wider_gap_merges_the_same_hits_into_fewer_blocks(self):
        # Same records, one grouping knob: proves gap_sec is actually applied
        # rather than the default being used whatever is sent.
        body = self.post(group="true", gap_sec=3600).json()
        self.assertEqual(body["total_blocks"], 1)
        self.assertEqual(body["blocks"][0]["candidate_count"], 5)
        self.assertEqual(body["blocks"][0]["breaks"], 4)

    def test_blocks_are_paged_while_the_total_describes_the_whole_window(self):
        body = self.post(group="true", gap_sec=300, page=2, page_size=2).json()
        self.assertEqual(body["page"], 2)
        self.assertEqual(body["page_size"], 2)
        self.assertEqual(len(body["blocks"]), 2)
        self.assertEqual(body["total_blocks"], 5, "the total is the window, not the page")

    def test_a_page_past_the_end_is_empty_rather_than_an_error(self):
        body = self.post(group="true", page=99, page_size=2).json()
        self.assertEqual(body["blocks"], [])
        self.assertEqual(body["total_blocks"], 5)

    def test_a_page_carries_only_its_own_blocks_raw_records(self):
        body = self.post(group="true", gap_sec=300, page=1, page_size=2).json()
        self.assertEqual(len(body["blocks"]), 2)
        # One record per stay here, so the page's candidates match its blocks.
        self.assertEqual(len(body["candidates"]), 2,
                         "a whole day of candidates must not ride along with one page")

    def test_the_hard_cap_sets_capped_on_a_grouped_search(self):
        self.store = FakeStore(5000)
        self.app.dependency_overrides[qdrant_appearance] = lambda: self.store
        with mock.patch.object(jroute, "_SEARCH_HARD_CAP", 300), \
             mock.patch.object(jroute, "_SEARCH_PAGE_SIZE", 100):
            body = self.post(group="true", gap_sec=300).json()
        self.assertTrue(body["capped"])
        self.assertEqual(body["total_matched"], 300)

    def test_a_grouped_search_is_audited_as_grouped_and_capped(self):
        # Rule 3: every search is audited, and the record has to say what the
        # operator was shown — a capped day answered a narrower question.
        self.store = FakeStore(5000)
        self.app.dependency_overrides[qdrant_appearance] = lambda: self.store
        with mock.patch.object(jroute, "_SEARCH_HARD_CAP", 300), \
             mock.patch.object(jroute, "_SEARCH_PAGE_SIZE", 100):
            self.post(group="true")
        jroute.audit_log.record.assert_awaited()
        meta = jroute.audit_log.record.await_args.kwargs["metadata"]
        self.assertTrue(meta["grouped"])
        self.assertTrue(meta["capped"])

    # ── tenant ─────────────────────────────────────────────────────────────
    def test_the_route_resolves_its_tenant_from_the_token(self):
        # Rule 2, as the skill requires: a route that stopped depending on
        # current_tenant_id would accept whatever tenant the caller claimed.
        route = next(r for r in jroute.router.routes
                     if getattr(r, "path", "").endswith("/search"))
        deps = {d.call for d in route.dependant.dependencies}
        self.assertIn(current_tenant_id, deps)


class BreakGapIsSentTest(unittest.TestCase):
    """The grouped response must carry the gap its break counts were taken at.

    Without it the browser keeps its own hand-typed copy of a service setting.
    Retune JOURNEY_BLOCK_BREAK_GAP_SEC and the same stay reports one number
    from the server's grouping and a different one from the browser's count of
    the same records — two break counts for one visit, on one screen.
    """

    def test_the_response_model_requires_it(self):
        # Required, not optional-with-a-default: a default here would be a
        # second copy of the number, in the place hardest to notice.
        from vms_face.journey.contracts import SearchBlocksResponse
        field = SearchBlocksResponse.model_fields["break_gap_sec"]
        self.assertTrue(field.is_required(),
                        "an optional break_gap_sec is just another hidden default")

    def test_the_route_sends_the_gap_it_actually_counted_with(self):
        """The response's gap and the clustering's gap must be the same name.

        Checked separately for each, because the two call sites spell the
        argument identically: searching the whole function for the text passes
        on the clustering call alone, however the response was built.
        """
        import inspect
        from vms_face.api.routes import journey as jroute
        src = inspect.getsource(jroute.journey_search)

        clustering = src.split("collapse_blocks_with_members")[1]
        clustering = clustering[: clustering.index(")")]
        self.assertIn("break_gap_sec=_BREAK_GAP_SEC", clustering,
                      "the blocks are not being counted at the configured gap")

        response = src.split("return SearchBlocksResponse(")[1]
        self.assertIn("break_gap_sec=_BREAK_GAP_SEC", response,
                      "the response reports a gap other than the one it counted with")

    def test_the_ungrouped_response_does_not_gain_the_field(self):
        # Live mode's contract is pinned by UNGROUPED_KEYS above; this says why
        # break_gap_sec is absent there rather than leaving it to look forgotten.
        # An ungrouped response carries raw candidates and counts no breaks, so
        # it has no gap to report.
        from vms_face.journey.contracts import SearchResponse
        self.assertNotIn("break_gap_sec", SearchResponse.model_fields)
