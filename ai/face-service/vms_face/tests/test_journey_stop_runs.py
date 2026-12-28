"""When two detections are one stop on a journey, and when they are two.

The rule lives in `vms_face/journey/runs.py` so it can be tested here: the
route that uses it (`api/routes/journey.py`) needs FastAPI and SQLAlchemy to
import at all, and a threshold nobody can run a test against is a threshold
nobody can change safely.

Pure; no GPU, Qdrant, Redis, Postgres or FastAPI needed. Run it anywhere:

    cd ai/face-service && python -m unittest vms_face.tests.test_journey_stop_runs -v
"""
from __future__ import annotations

import datetime as dt
import unittest
import uuid

from vms_face.journey.runs import (
    BREAK_GAP_SEC,
    STOP_GAP_SEC,
    best_snapshot,
    count_breaks,
    cover,
    split_runs,
)

CAM_A = "04b149863bc7441cafee03b7"
CAM_B = "7c22a0f1b4de4a9e8f1c2d30"
T0 = dt.datetime(2026, 12, 21, 16, 6, 15, tzinfo=dt.timezone.utc)


def _event(
    camera_id: str = CAM_A,
    *,
    seconds: float = 0,
    kind: str = "match",
    snapshot: str | None = None,
    quality: float | None = None,
    similarity: float | None = None,
    when: dt.datetime | None = None,
) -> dict:
    """One DetectionEvent as `_event_row` hands it over."""
    return {
        "event_id": str(uuid.uuid4()),
        "camera_id": camera_id,
        "camera_code": camera_id,
        "camera_name": None,
        "location": None,
        "zone": None,
        "kind": kind,
        "track_id": "t1",
        "snapshot_uri": snapshot,
        "quality_score": quality,
        "similarity": similarity,
        "occurred_at": T0 + dt.timedelta(seconds=seconds) if when is None else when,
    }


def _old_rule(events: list[dict]) -> list[list[dict]]:
    """THE RULE THIS REPLACED, restored here and nowhere else.

    Consecutive events from the same camera are one stop. No clock in it, and
    an alert absorbed into whatever run it landed in. Several tests below are
    worth nothing without it: they would pass just as well against a rule that
    had always done the right thing, and then nobody would know whether the
    threshold they are about to change was ever load-bearing.
    """
    runs: list[list[dict]] = []
    for event in events:
        if runs and runs[-1][-1]["camera_id"] == event["camera_id"]:
            runs[-1].append(event)
        else:
            runs.append([event])
    return runs


class AStandStillIsOneStopTest(unittest.TestCase):
    """The case the chapter was written from: one doorway, twenty-six minutes.

    139 recognised frames, because the appearance throttle does not thin these
    — it governs the forensic search index, and match_worker.py writes the
    DetectionEvent before that decision is taken.
    """

    def setUp(self):
        # 139 frames spread evenly over 26 minutes: a gap of about 11 seconds,
        # which is what a camera recognising a motionless person produces.
        self.span_sec = 26 * 60
        self.frames = [
            _event(seconds=round(i * self.span_sec / 138, 3)) for i in range(139)
        ]

    def test_twenty_six_minutes_at_one_camera_is_one_stop(self):
        runs = split_runs(self.frames)
        self.assertEqual(len(runs), 1)
        self.assertEqual(len(runs[0]), 139, "every frame is still accounted for")

    def test_the_stop_count_is_an_order_of_magnitude_below_the_frame_count(self):
        runs = split_runs(self.frames)
        self.assertLessEqual(len(runs) * 10, len(self.frames))

    def test_the_first_and_last_times_are_untouched(self):
        """Merging may not move the evidence. These two timestamps are what an
        operator quotes: when the person arrived and when they were last seen."""
        run = split_runs(self.frames)[0]
        self.assertEqual(run[0]["occurred_at"], self.frames[0]["occurred_at"])
        self.assertEqual(run[-1]["occurred_at"], self.frames[-1]["occurred_at"])
        self.assertEqual(
            (run[-1]["occurred_at"] - run[0]["occurred_at"]).total_seconds(),
            self.span_sec,
        )

    def test_the_old_rule_agreed_about_this_case(self):
        """THE PREMISE, stated honestly.

        The route has merged same-camera runs since this service was written,
        so a stand-still clip was ALREADY one stop and this test would have
        passed before the gap existed. What the gap changes is the opposite
        case — see TheGapEndsAStopTest. Writing this down stops the next
        person reading the stand-still test as proof that the threshold does
        something.
        """
        self.assertEqual(len(_old_rule(self.frames)), 1)


class TheGapEndsAStopTest(unittest.TestCase):
    """What the threshold is actually for: a return visit, not a stand-still."""

    def setUp(self):
        # Seen at the loading bay in the morning, and again after the shift.
        # Nowhere else in between, which is ordinary on an estate with one
        # AI camera.
        self.morning = _event(seconds=0)
        self.evening = _event(seconds=8 * 60 * 60)

    def test_a_return_visit_hours_later_is_a_second_stop(self):
        runs = split_runs([self.morning, self.evening])
        self.assertEqual(len(runs), 2)

    def test_the_premise_the_old_rule_called_that_one_eight_hour_stop(self):
        """The defect, in the shape the operator met it.

        One card, 09:00 to 17:00, "dwell 8 hours" — a measurement of nothing,
        and indistinguishable on screen from somebody who really had stood
        there all day.
        """
        runs = _old_rule([self.morning, self.evening])
        self.assertEqual(len(runs), 1)
        dwell = (runs[0][-1]["occurred_at"] - runs[0][0]["occurred_at"]).total_seconds()
        self.assertEqual(dwell, 8 * 60 * 60)

    def test_a_gap_exactly_at_the_threshold_is_still_one_stop(self):
        """Wider than the gap, not as wide as it: the same comparison
        count_breaks uses, so the two cannot disagree at the boundary."""
        runs = split_runs([_event(seconds=0), _event(seconds=STOP_GAP_SEC)])
        self.assertEqual(len(runs), 1)

    def test_one_second_past_the_threshold_splits(self):
        runs = split_runs([_event(seconds=0), _event(seconds=STOP_GAP_SEC + 1)])
        self.assertEqual(len(runs), 2)

    def test_the_gap_is_measured_between_frames_not_from_the_stop_start(self):
        """An hour of continuous sightings is one stop, not twelve.

        Measuring from the start of the run would end every stop at the
        threshold however busy it was — the stand-still clip above would come
        back as six stops of five minutes each.
        """
        frames = [_event(seconds=i * 30) for i in range(120)]  # an hour, 30s apart
        self.assertEqual(len(split_runs(frames)), 1)

    def test_a_configured_gap_is_used_exactly_as_set(self):
        pair = [_event(seconds=0), _event(seconds=120)]
        self.assertEqual(len(split_runs(pair, gap_sec=60)), 2)
        self.assertEqual(len(split_runs(pair, gap_sec=600)), 1)

    def test_a_gap_of_zero_puts_every_frame_in_its_own_stop(self):
        """Self-defeating, not invalid. The number is used as configured and
        settings.config_notes() says so at boot — nothing here quietly raises
        it, because a value that is not the value in the file is worse."""
        frames = [_event(seconds=i) for i in range(5)]
        self.assertEqual(len(split_runs(frames, gap_sec=0)), 5)


class ACameraChangeAlwaysSplitsTest(unittest.TestCase):
    def test_two_cameras_a_second_apart_are_two_stops(self):
        runs = split_runs([_event(CAM_A, seconds=0), _event(CAM_B, seconds=1)])
        self.assertEqual(len(runs), 2)

    def test_coming_back_to_the_first_camera_is_a_third_stop(self):
        """The route is a sequence, not a set: A then B then A is three stops,
        because the person walked the corridor twice."""
        runs = split_runs([
            _event(CAM_A, seconds=0),
            _event(CAM_B, seconds=10),
            _event(CAM_A, seconds=20),
        ])
        self.assertEqual(len(runs), 3)
        self.assertEqual([r[0]["camera_id"] for r in runs], [CAM_A, CAM_B, CAM_A])


class AnAlertIsNeverMergedAwayTest(unittest.TestCase):
    """An alert is the thing the page was opened for. It cannot be absorbed."""

    def setUp(self):
        self.events = [
            _event(seconds=0),
            _event(seconds=10),
            _event(seconds=20, kind="alert"),
            _event(seconds=30),
            _event(seconds=40),
        ]

    def test_an_alert_mid_run_cuts_it_into_three(self):
        runs = split_runs(self.events)
        self.assertEqual(len(runs), 3)
        self.assertEqual([len(r) for r in runs], [2, 1, 2])

    def test_the_alert_keeps_its_own_moment(self):
        """Absorbed into a twenty-minute stop, an alert has no time of its own:
        the card says "needs review" and the operator cannot tell when inside
        those twenty minutes to look."""
        alert_run = split_runs(self.events)[1]
        self.assertEqual(len(alert_run), 1)
        self.assertEqual(alert_run[0]["occurred_at"], self.events[2]["occurred_at"])

    def test_two_alerts_in_a_row_stay_two_stops(self):
        runs = split_runs([_event(seconds=0, kind="alert"), _event(seconds=1, kind="alert")])
        self.assertEqual(len(runs), 2, "two things to review are two things to review")

    def test_the_premise_the_old_rule_swallowed_it(self):
        """One stop of five frames, with the alert inside it."""
        self.assertEqual(len(_old_rule(self.events)), 1)

    def test_the_alert_kind_is_the_caller_s_to_name(self):
        """The route passes EventKind.ALERT.value rather than this module
        importing the domain enums: importing them pulls in the whole domain
        package and this module has to stay loadable on its own."""
        events = [_event(seconds=0), _event(seconds=10, kind="needs_review")]
        self.assertEqual(len(split_runs(events)), 1, "unknown kinds are ordinary frames")
        self.assertEqual(len(split_runs(events, alert_kind="needs_review")), 2)


class BreaksInsideAStopTest(unittest.TestCase):
    def test_breaks_count_the_quiet_stretches_not_the_frames(self):
        """N breaks means N quiet stretches — not N+1, not the frame count.
        The browser's countBreaks and cluster.count_breaks say the same, so a
        stop, a search stay and a browser-grouped block cannot report three
        different numbers for the same minutes."""
        run = [_event(seconds=0), _event(seconds=120), _event(seconds=130), _event(seconds=400)]
        self.assertEqual(count_breaks(run), 2)

    def test_a_still_run_reports_none(self):
        run = [_event(seconds=i * 11) for i in range(139)]
        self.assertEqual(count_breaks(run), 0)

    def test_a_gap_exactly_at_the_break_gap_is_not_a_break(self):
        run = [_event(seconds=0), _event(seconds=BREAK_GAP_SEC)]
        self.assertEqual(count_breaks(run), 0)
        self.assertEqual(count_breaks([_event(seconds=0), _event(seconds=BREAK_GAP_SEC + 1)]), 1)

    def test_a_single_frame_has_no_gaps_to_count(self):
        self.assertEqual(count_breaks([_event(seconds=0)]), 0)
        self.assertEqual(count_breaks([]), 0)

    def test_a_break_gap_at_or_above_the_stop_gap_can_never_fire(self):
        """Why settings.config_notes() warns about that pair: a gap that wide
        ends the stop instead of being counted inside it. Shown rather than
        asserted on the warning, because this is the arithmetic the warning is
        about."""
        frames = [_event(seconds=0), _event(seconds=STOP_GAP_SEC)]
        inside_one_stop = split_runs(frames)[0]
        self.assertEqual(count_breaks(inside_one_stop, break_gap_sec=STOP_GAP_SEC), 0)


class TheCoverIsTheBestFrameTest(unittest.TestCase):
    def test_the_best_scoring_frame_wins_over_the_last_one(self):
        """The last frame of a stay is usually the person walking out of it."""
        run = [
            _event(seconds=0, snapshot="s3://good", quality=0.9, similarity=0.8),
            _event(seconds=10, snapshot="s3://leaving", quality=0.2, similarity=0.5),
        ]
        self.assertEqual(best_snapshot(run), "s3://good")

    def test_the_premise_the_old_rule_took_whichever_came_last(self):
        run = [
            _event(seconds=0, snapshot="s3://good", quality=0.9, similarity=0.8),
            _event(seconds=10, snapshot="s3://leaving", quality=0.2, similarity=0.5),
        ]
        last_with_a_snapshot = [e for e in run if e.get("snapshot_uri")][-1]
        self.assertEqual(last_with_a_snapshot["snapshot_uri"], "s3://leaving")

    def test_quality_times_similarity_not_similarity_alone(self):
        """The strongest MATCH in a stay is frequently a small or motion-blurred
        face that embedded well. It is the right answer to "is this them?" and
        the wrong picture for somebody who has to recognise them by eye — the
        same reasoning cluster.py's _cover records for a search stay."""
        run = [
            _event(seconds=0, snapshot="s3://blurred", quality=0.1, similarity=0.99),
            _event(seconds=10, snapshot="s3://clear", quality=0.9, similarity=0.80),
        ]
        self.assertEqual(best_snapshot(run), "s3://clear")

    def test_rows_written_before_quality_scoring_rank_by_similarity(self):
        run = [
            _event(seconds=0, snapshot="s3://weak", similarity=0.55),
            _event(seconds=10, snapshot="s3://strong", similarity=0.92),
        ]
        self.assertEqual(best_snapshot(run), "s3://strong")

    def test_an_unscored_run_keeps_the_picture_it_always_had(self):
        """Nothing scored at all: the last one, which is exactly what this
        route did before scores were consulted. Old data must not change
        appearance because a new rule arrived."""
        run = [_event(seconds=0, snapshot="s3://first"), _event(seconds=10, snapshot="s3://last")]
        self.assertEqual(best_snapshot(run), "s3://last")

    def test_a_scored_frame_beats_one_we_know_nothing_about(self):
        run = [
            _event(seconds=0, snapshot="s3://scored", quality=0.6, similarity=0.6),
            _event(seconds=10, snapshot="s3://unscored"),
        ]
        self.assertEqual(best_snapshot(run), "s3://scored")

    def test_only_a_frame_that_has_a_snapshot_can_be_the_cover(self):
        """Picking the best-scoring frame and then finding it has no crop would
        leave the stop with no picture, where the old rule showed something."""
        run = [
            _event(seconds=0, snapshot=None, quality=0.99, similarity=0.99),
            _event(seconds=10, snapshot="s3://only", quality=0.1, similarity=0.1),
        ]
        self.assertEqual(best_snapshot(run), "s3://only")

    def test_a_run_with_no_pictures_admits_it(self):
        self.assertIsNone(best_snapshot([_event(seconds=0), _event(seconds=10)]))
        self.assertIsNone(cover([]))

    def test_an_empty_string_is_not_a_picture(self):
        self.assertIsNone(best_snapshot([_event(seconds=0, snapshot="   ")]))


class BrokenRowsDoNotShatterTheRouteTest(unittest.TestCase):
    def test_a_row_with_no_timestamp_is_not_a_split(self):
        """One unusable record must not turn one visit into three cards. The
        gap is unknown, so the frames stay together — which is what the rule
        without a clock did, rather than a new failure mode."""
        run = [_event(seconds=0), _event(when="not a time"), _event(seconds=10)]
        self.assertEqual(len(split_runs(run)), 1)

    def test_an_untimed_row_is_not_counted_as_a_break_either(self):
        run = [_event(seconds=0), _event(when=None), _event(seconds=10)]
        self.assertEqual(count_breaks(run), 0)

    def test_nothing_in_gives_nothing_out(self):
        self.assertEqual(split_runs([]), [])
        self.assertEqual(split_runs(None), [])

    def test_a_non_dict_in_the_list_is_skipped_not_fatal(self):
        self.assertEqual(len(split_runs([_event(seconds=0), None, _event(seconds=10)])[0]), 2)


if __name__ == "__main__":
    unittest.main()
