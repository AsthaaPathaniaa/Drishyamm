"""Server-side grouping for POST /journey/search — blocks, paging, capped flag.

Pure logic + a TestClient route; no GPU, Qdrant, Redis or Postgres needed.

Run inside the ai container:

    cd /srv/app/face_detection && python -m unittest vms_face.tests.test_journey_blocks -v
"""
from __future__ import annotations

import asyncio
import datetime as dt
import unittest
import uuid
from unittest import mock

from vms_face.journey.cluster import (
    collapse,
    collapse_blocks,
    collapse_blocks_with_members,
    count_breaks,
)
from vms_face.journey.contracts import Candidate
from vms_face.journey.search import query_appearance, query_appearance_window

CAM_A = uuid.uuid4()
CAM_B = uuid.uuid4()
TENANT = uuid.uuid4()
T0 = dt.datetime(2026, 12, 1, 9, 0, 0, tzinfo=dt.timezone.utc)


def cand(offset_sec: int, *, cam: uuid.UUID = CAM_A, sim: float = 0.5, track: str | None = None,
         snap: str | None = None, saved_after_sec: int | None = None,
         quality: float | None = None) -> Candidate:
    occurred = T0 + dt.timedelta(seconds=offset_sec)
    return Candidate(
        appearance_id=uuid.uuid4(),
        camera_id=cam,
        camera_code="GATE-01" if cam == CAM_A else "DOOR-02",
        occurred_at=occurred,
        saved_at=(occurred + dt.timedelta(seconds=saved_after_sec)
                  if saved_after_sec is not None else None),
        similarity=sim,
        quality_score=quality,
        track_id=track,
        snapshot_uri=snap,
    )


# ── blocks ──────────────────────────────────────────────────────────────────
class BlockShapeTest(unittest.TestCase):
    def test_a_block_carries_first_last_and_best_snapshot(self):
        # Best match sits in the MIDDLE, so a passing test cannot be explained
        # by first/last/best all pointing at the same record.
        items = [
            cand(0, sim=0.60, snap="s3://first.jpg"),
            cand(10, sim=0.95, snap="s3://best.jpg"),
            cand(20, sim=0.55, snap="s3://last.jpg"),
        ]
        blocks = collapse_blocks(items, window_sec=300)
        self.assertEqual(len(blocks), 1)
        b = blocks[0]
        self.assertEqual(b.first_snapshot_uri, "s3://first.jpg")
        self.assertEqual(b.best_snapshot_uri, "s3://best.jpg")
        self.assertEqual(b.last_snapshot_uri, "s3://last.jpg")
        self.assertEqual(b.candidate_count, 3)
        self.assertEqual(b.started_at, T0)
        self.assertEqual(b.ended_at, T0 + dt.timedelta(seconds=20))
        self.assertAlmostEqual(b.best_similarity, 0.95)

    def test_breaks_count_quiet_gaps_inside_a_stay_not_records(self):
        # Two gaps over 60s inside one 300s-grouped stay → 2 breaks, from 4
        # records. A count of records (4) or of stays (1) would both fail.
        items = [cand(0), cand(90), cand(100), cand(250)]
        blocks = collapse_blocks(items, window_sec=300, break_gap_sec=60)
        self.assertEqual(len(blocks), 1, "all four are one stay on a 300s gap")
        self.assertEqual(blocks[0].breaks, 2)

    def test_a_gap_exactly_on_the_break_threshold_is_not_a_break(self):
        # Strictly wider than the gap, so the boundary is not a break. Matches
        # the browser's `> gapSec * 1000`.
        self.assertEqual(count_breaks([cand(0), cand(60)], break_gap_sec=60), 0)
        self.assertEqual(count_breaks([cand(0), cand(61)], break_gap_sec=60), 1)

    def test_one_record_has_no_breaks_and_a_zero_length_span(self):
        blocks = collapse_blocks([cand(0, snap="s3://only.jpg")], window_sec=300)
        b = blocks[0]
        self.assertEqual(b.breaks, 0)
        self.assertEqual(b.started_at, b.ended_at)
        self.assertEqual(b.first_snapshot_uri, b.last_snapshot_uri)

    def test_blocks_and_sightings_group_the_same_records_the_same_way(self):
        # collapse() feeds /stitch and collapse_blocks() feeds the UI. If they
        # ever disagreed, the video would not match the timeline it came from.
        items = [cand(0), cand(10), cand(900), cand(5, cam=CAM_B), cand(400, track="t1"),
                 cand(1200, track="t1")]
        sightings = collapse(items, window_sec=300)
        blocks = collapse_blocks(items, window_sec=300)
        self.assertEqual(len(sightings), len(blocks))
        self.assertEqual(
            [(s.camera_id, s.started_at, s.ended_at, s.candidate_count) for s in sightings],
            [(b.camera_id, b.started_at, b.ended_at, b.candidate_count) for b in blocks],
        )

    def test_each_block_comes_back_with_exactly_its_own_records(self):
        # The route returns one page of blocks plus those blocks' records, and
        # trusts this pairing for it. Two cameras and two stays each, so a
        # pairing that drifted by one would show up.
        items = [cand(0), cand(10), cand(900), cand(910),
                 cand(5, cam=CAM_B), cand(1200, cam=CAM_B)]
        pairs = collapse_blocks_with_members(items, window_sec=300)
        self.assertEqual(len(pairs), 4)
        for block, members in pairs:
            self.assertEqual(len(members), block.candidate_count)
            for m in members:
                self.assertEqual(m.camera_id, block.camera_id)
                self.assertGreaterEqual(m.occurred_at, block.started_at)
                self.assertLessEqual(m.occurred_at, block.ended_at)
        # Every record is accounted for exactly once across the blocks.
        paired = [m.appearance_id for _, members in pairs for m in members]
        self.assertEqual(sorted(map(str, paired)), sorted(str(c.appearance_id) for c in items))

    def test_the_paired_blocks_are_the_blocks(self):
        items = [cand(0), cand(900), cand(5, cam=CAM_B)]
        plain = collapse_blocks(items, window_sec=300)
        paired = [b for b, _ in collapse_blocks_with_members(items, window_sec=300)]
        self.assertEqual(
            [(b.camera_id, b.started_at, b.candidate_count) for b in plain],
            [(b.camera_id, b.started_at, b.candidate_count) for b in paired],
        )

    def test_blocks_are_chronological_across_cameras(self):
        blocks = collapse_blocks([cand(600, cam=CAM_B), cand(0, cam=CAM_A)], window_sec=300)
        self.assertEqual([b.camera_id for b in blocks], [CAM_A, CAM_B])


# ── which crop represents a stay ────────────────────────────────────────────
class CoverTest(unittest.TestCase):
    def test_the_cover_is_the_best_quality_times_similarity_not_the_best_match(self):
        # The strongest match is a 0.2-quality crop: a small, blurred face that
        # embedded well. It answers "is this them?" and is the wrong picture to
        # put in front of someone who has to recognise them by eye.
        items = [
            cand(0, sim=0.99, quality=0.20, snap="s3://blurred.jpg"),
            cand(10, sim=0.80, quality=0.90, snap="s3://sharp.jpg"),
        ]
        block = collapse_blocks(items, window_sec=300)[0]
        self.assertEqual(block.best_snapshot_uri, "s3://sharp.jpg")

    def test_the_match_percentage_still_reports_the_strongest_match(self):
        # The card shows the cover AND a "% match". Taking the percentage from
        # the cover would quietly lower every stay's confidence.
        items = [
            cand(0, sim=0.99, quality=0.20, snap="s3://blurred.jpg"),
            cand(10, sim=0.80, quality=0.90, snap="s3://sharp.jpg"),
        ]
        block = collapse_blocks(items, window_sec=300)[0]
        self.assertAlmostEqual(block.best_similarity, 0.99)
        sighting = collapse(items, window_sec=300)[0]
        self.assertAlmostEqual(sighting.best_similarity, 0.99)

    def test_quality_does_not_override_a_far_better_match(self):
        # It is a product, not a tie-break: a perfect crop of a weak match must
        # not become the cover for a stay it barely belongs to.
        items = [
            cand(0, sim=0.95, quality=0.70, snap="s3://good-both.jpg"),   # 0.665
            cand(10, sim=0.30, quality=1.00, snap="s3://sharp-stranger.jpg"),  # 0.30
        ]
        block = collapse_blocks(items, window_sec=300)[0]
        self.assertEqual(block.best_snapshot_uri, "s3://good-both.jpg")

    def test_records_with_no_quality_keep_the_cover_they_had(self):
        # Older rows carry no quality. They must rank by similarity alone
        # rather than all collapse to a score of zero.
        items = [cand(0, sim=0.60, snap="s3://weak.jpg"), cand(10, sim=0.90, snap="s3://strong.jpg")]
        block = collapse_blocks(items, window_sec=300)[0]
        self.assertEqual(block.best_snapshot_uri, "s3://strong.jpg")

    def test_a_scored_crop_beats_one_we_know_nothing_about(self):
        items = [
            cand(0, sim=0.95, snap="s3://unscored.jpg"),
            cand(10, sim=0.90, quality=0.90, snap="s3://scored.jpg"),
        ]
        block = collapse_blocks(items, window_sec=300)[0]
        self.assertEqual(block.best_snapshot_uri, "s3://scored.jpg")

    def test_the_cover_choice_is_deterministic_on_a_tie(self):
        items = [
            cand(0, sim=0.80, quality=0.50, snap="s3://a.jpg"),
            cand(10, sim=0.50, quality=0.80, snap="s3://b.jpg"),   # same product
        ]
        first = collapse_blocks(items, window_sec=300)[0].best_snapshot_uri
        again = collapse_blocks(list(reversed(items)), window_sec=300)[0].best_snapshot_uri
        self.assertEqual(first, again)
        self.assertEqual(first, "s3://a.jpg", "similarity breaks the tie")


# ── save delay ──────────────────────────────────────────────────────────────
class SavedAtTest(unittest.TestCase):
    def test_a_stay_carries_the_save_time_of_the_record_that_opens_it(self):
        # The card pairs started_at with saved_at, so they must describe the
        # same record. The BEST match here is the late one with a different
        # delay — taking saved_at from `best` (as every other field does) would
        # pair 14:02 with the save time of a 14:04 record.
        items = [
            cand(0, sim=0.60, saved_after_sec=240),    # opens the stay
            cand(120, sim=0.99, saved_after_sec=5),    # best match
        ]
        block = collapse_blocks(items, window_sec=300)[0]
        self.assertEqual(block.started_at, items[0].occurred_at)
        self.assertEqual(block.saved_at, items[0].saved_at)
        self.assertNotEqual(block.saved_at, items[1].saved_at)

    def test_the_same_holds_for_a_sighting(self):
        items = [cand(0, sim=0.60, saved_after_sec=240), cand(120, sim=0.99, saved_after_sec=5)]
        sighting = collapse(items, window_sec=300)[0]
        self.assertEqual(sighting.saved_at, items[0].saved_at)

    def test_records_written_before_save_times_were_logged_read_as_unknown(self):
        # Not zero and not "now": the delay is unknown, and the UI shows one
        # time instead of inventing a second.
        block = collapse_blocks([cand(0), cand(30)], window_sec=300)[0]
        self.assertIsNone(block.saved_at)

    def test_out_of_order_arrival_still_opens_the_stay_with_the_earliest(self):
        later = cand(120, saved_after_sec=5)
        earlier = cand(0, saved_after_sec=240)
        block = collapse_blocks([later, earlier], window_sec=300)[0]
        self.assertEqual(block.saved_at, earlier.saved_at)


class SavedAtFromPayloadTest(unittest.TestCase):
    """saved_at has to survive the Qdrant payload -> Candidate mapping, or the
    cards have nothing to show however well the worker writes it."""

    def read(self, payload_extra):
        class One:
            async def search(self, **_kw):
                return [{
                    "point_id": uuid.uuid4(),
                    "score": 0.9,
                    "payload": {
                        "camera_id": str(CAM_A),
                        "occurred_at_ts": int(T0.timestamp()),
                        **payload_extra,
                    },
                }]
        rows = asyncio.run(query_appearance(
            One(), tenant_id=TENANT, embedding=[0.1], window_start=T0 - dt.timedelta(days=1),
            window_end=T0 + dt.timedelta(days=1), min_similarity=0.5, camera_ids=None, top_k=10,
        ))
        return rows[0]

    def test_an_epoch_save_time_comes_through(self):
        saved = T0 + dt.timedelta(minutes=4)
        row = self.read({"saved_at_ts": int(saved.timestamp())})
        self.assertEqual(row["saved_at"], saved)
        # and it reaches the contract, not just the dict
        self.assertEqual(Candidate(**row).saved_at, saved)

    def test_an_iso_save_time_comes_through(self):
        saved = T0 + dt.timedelta(minutes=4)
        row = self.read({"saved_at": saved.isoformat()})
        self.assertEqual(row["saved_at"], saved)

    def test_a_payload_without_one_reads_as_unknown(self):
        self.assertIsNone(self.read({})["saved_at"])

    def test_the_capture_time_is_not_reused_as_the_save_time(self):
        # The failure that would make every card claim a zero delay.
        row = self.read({})
        self.assertEqual(row["occurred_at"], T0)
        self.assertIsNone(row["saved_at"])


# ── paged window fetch ──────────────────────────────────────────────────────
class FakeStore:
    """Serves a fixed ranked result set by offset/limit, recording every call."""

    def __init__(self, total: int, *, repeat_first: bool = False):
        self._total = total
        self._repeat_first = repeat_first
        self.calls: list[dict] = []
        self._ids = [uuid.uuid4() for _ in range(total)]

    async def search(self, *, tenant_id, vector, top_k, score_threshold=None,
                     extra_must=None, offset=0):
        self.calls.append({"tenant_id": tenant_id, "top_k": top_k, "offset": offset})
        out = []
        for i in range(offset, min(offset + top_k, self._total)):
            idx = 0 if (self._repeat_first and offset > 0 and i == offset) else i
            out.append({
                "point_id": self._ids[idx],
                "score": 0.9,
                "payload": {
                    "camera_id": str(CAM_A),
                    "occurred_at_ts": int((T0 + dt.timedelta(seconds=idx)).timestamp()),
                },
            })
        return out


def walk(store, *, page_size, hard_cap):
    return asyncio.run(query_appearance_window(
        store,
        tenant_id=TENANT,
        embedding=[0.1, 0.2],
        window_start=T0 - dt.timedelta(days=1),
        window_end=T0 + dt.timedelta(days=1),
        min_similarity=0.5,
        camera_ids=None,
        page_size=page_size,
        hard_cap=hard_cap,
    ))


class PagedFetchTest(unittest.TestCase):
    def test_it_walks_past_one_page_to_cover_the_window(self):
        store = FakeStore(250)
        rows, capped = walk(store, page_size=100, hard_cap=1000)
        self.assertEqual(len(rows), 250, "a single 100-hit page would have stopped at 100")
        self.assertFalse(capped, "the window ran out, so nothing was cut short")
        self.assertEqual([c["offset"] for c in store.calls], [0, 100, 200])

    def test_an_exhausted_window_is_never_reported_as_capped(self):
        # Exactly one full page, then an empty one: the walk ends because the
        # window ended, not because a limit stopped it.
        store = FakeStore(100)
        rows, capped = walk(store, page_size=100, hard_cap=1000)
        self.assertEqual(len(rows), 100)
        self.assertFalse(capped)

    def test_the_hard_cap_stops_the_walk_and_says_so(self):
        store = FakeStore(5000)
        rows, capped = walk(store, page_size=100, hard_cap=300)
        self.assertEqual(len(rows), 300)
        self.assertTrue(capped, "there were 4700 more matches we did not fetch")

    def test_a_window_that_ends_exactly_on_the_cap_is_not_capped(self):
        # The boundary case that would otherwise warn on a complete day.
        store = FakeStore(300)
        rows, capped = walk(store, page_size=100, hard_cap=300)
        self.assertEqual(len(rows), 300)
        self.assertFalse(capped)

    def test_a_repeated_point_is_dropped_without_ending_the_walk(self):
        # Offset paging can hand back a point already seen. Counting it twice
        # would inflate a block's hit count; treating the short page as the end
        # of the window would lose the tail.
        store = FakeStore(250, repeat_first=True)
        rows, capped = walk(store, page_size=100, hard_cap=1000)
        ids = [r["appearance_id"] for r in rows]
        self.assertEqual(len(ids), len(set(ids)), "no appearance counted twice")
        self.assertEqual([c["offset"] for c in store.calls], [0, 100, 200],
                         "a duplicate must not cut the walk short")

    def test_every_page_carries_the_tenant(self):
        # Rule 2: the tenant filter is server-side on every query. A page that
        # forgot it would read another tenant's day.
        store = FakeStore(250)
        walk(store, page_size=100, hard_cap=1000)
        self.assertTrue(store.calls)
        for c in store.calls:
            self.assertEqual(c["tenant_id"], TENANT)
