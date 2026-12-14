"""Boot-time settings: what must stop the service, and what must only warn.

Three designs were possible for a break gap that clashes with the throttle
interval, and only one of them keeps the operator in control:

  refuse to boot      a tuning edit to one env var takes face search down.
  correct it silently the number on screen is not the number in the file.
  use it and warn     what this does.

The cost of the third is a wrong "n breaks" label on a stay until someone reads
the warning. No record is lost and no search breaks, which is why it does not
justify either of the other two. A real contradiction the service cannot act on
at all — a hard cap below one page, so every search calls itself truncated — is
still worth refusing to start for.

Run inside the ai container:

    cd /srv/app/face_detection && python -m unittest vms_face.tests.test_settings_consistency -v
"""
from __future__ import annotations

import unittest
import uuid

from vms_face.config.settings import Settings


def mk(**kw) -> Settings:
    return Settings(**kw)


def inspect_source(fn) -> str:
    import inspect
    return inspect.getsource(fn)


class TheConfiguredValueIsObeyedTest(unittest.TestCase):
    """No setting here is ever silently changed. That is the whole contract."""

    def test_the_shipped_defaults_are_used_as_written_and_say_nothing(self):
        s = mk()
        self.assertEqual(s.appearance_min_interval_sec, 180)
        # 60, not 240: the throttle ships disabled, so records arrive every
        # second or two and a quiet minute is a real absence. 240 was the number
        # a THROTTLED track needs, and carrying it while the throttle is off
        # swallows genuine two-minute absences to guard against a rhythm nothing
        # is producing.
        self.assertEqual(s.journey_block_break_gap_sec, 60)
        self.assertFalse(s.appearance_throttle_enabled, "the premise of the 60 above")
        self.assertEqual(s.config_notes(), [], "a sane default must not warn about itself")

    def test_turning_the_throttle_on_without_raising_the_gap_warns(self):
        """Why 60 is allowed to be the default rather than derived: the operator
        is told. This is the safety net the 'use it and warn' design was chosen
        for, so it is the test that earns that choice."""
        s = mk(appearance_throttle_enabled=True)
        notes = s.config_notes()
        self.assertTrue(notes, "an enabled throttle over a 60 s gap must say so")
        self.assertIn("JOURNEY_BLOCK_BREAK_GAP_SEC", notes[0])
        self.assertIn("APPEARANCE_MIN_INTERVAL_SEC", notes[0])
        # Warned, not corrected.
        self.assertEqual(s.journey_block_break_gap_sec, 60)

    def test_raising_the_gap_with_the_throttle_on_is_silent_again(self):
        s = mk(appearance_throttle_enabled=True, journey_block_break_gap_sec=240)
        self.assertEqual(s.config_notes(), [])

    def test_a_clashing_pair_still_uses_the_number_that_was_typed(self):
        # The case that used to refuse to boot, and then used to be corrected
        # to 660. Neither now: what was configured is what runs.
        s = mk(appearance_min_interval_sec=600)
        self.assertEqual(s.journey_block_break_gap_sec, 60)
        self.assertFalse(
            hasattr(s, "effective_block_break_gap_sec"),
            "no derived gap may exist — its existence is how overriding creeps back",
        )

    def test_nothing_in_a_clashing_pair_raises(self):
        mk(appearance_min_interval_sec=600).assert_consistent()      # must not raise
        mk(appearance_min_interval_sec=240,
           journey_block_break_gap_sec=240).assert_consistent()
        mk(journey_block_break_gap_sec=1).assert_consistent()


class NewSwitchesShipSafeTest(unittest.TestCase):
    """Defaults are a deployment decision, so they are pinned like any other.

    Merging to main deploys the testing server. Whatever these say is what runs
    there within minutes of the merge, before anyone chooses anything.
    """

    def test_the_appearance_throttle_ships_off(self):
        # The only irreversible change in this feature: a row it declines is
        # never written, not written late. It is opted into per environment
        # after watching vms_appearance_write_decisions_total, not inherited.
        self.assertFalse(mk().appearance_throttle_enabled)

    def test_the_throttle_being_off_means_every_candidate_is_written(self):
        # Off has to mean off before anything else happens, not "off except
        # for the rules that already ran". The proof is that decide() never
        # touches Redis: it is handed None, so any read at all is an
        # AttributeError rather than a silently different answer.
        import asyncio

        from vms_face.services.appearance_throttle import decide

        d = asyncio.run(decide(
            None,
            tenant_id=uuid.uuid4(),
            camera_id=uuid.uuid4(),
            track_id="t00000001",
            quality_score=0.01,       # would fail the quality rule
            occurred_at_ts=1.0,       # would fail the interval rule
            identified=True,          # so the unidentified exemption is not it
        ))
        self.assertTrue(d.write)
        self.assertEqual(d.reason, "throttle_off")

    def test_server_side_grouping_ships_on_but_is_switchable(self):
        # Grouping is the feature; it ships on. The switch exists so it can be
        # refused service-wide during an incident without a browser deploy.
        self.assertTrue(mk().journey_server_grouping_enabled)
        self.assertFalse(mk(journey_server_grouping_enabled=False)
                         .journey_server_grouping_enabled)

    def test_a_disabled_grouping_flag_makes_the_route_answer_the_old_shape(self):
        import importlib
        from vms_face.config import settings as live
        before = live.journey_server_grouping_enabled
        try:
            live.journey_server_grouping_enabled = False
            from vms_face.api.routes import journey as jroute
            importlib.reload(jroute)
            self.assertFalse(jroute._SERVER_GROUPING_ENABLED)
            src = inspect_source(jroute.journey_search)
            self.assertIn("if group and not _SERVER_GROUPING_ENABLED", src,
                          "the route does not honour the service-wide refusal")
            self.assertIn("group = False", src,
                          "a refusal must downgrade to the old shape, not error")
        finally:
            live.journey_server_grouping_enabled = before
            from vms_face.api.routes import journey as jroute
            importlib.reload(jroute)


class ItWarnsLoudlyInsteadTest(unittest.TestCase):
    """Exact control is only safe if a bad setting is impossible to miss."""

    def test_a_clashing_pair_warns_and_names_both_settings_and_the_effect(self):
        notes = mk(appearance_throttle_enabled=True,
                   appearance_min_interval_sec=600).config_notes()
        self.assertTrue(notes, "a self-defeating setting must not be silent")
        joined = " ".join(notes)
        for token in ("JOURNEY_BLOCK_BREAK_GAP_SEC", "APPEARANCE_MIN_INTERVAL_SEC"):
            self.assertIn(token, joined, f"the warning must name {token}")
        self.assertIn("as set", joined,
                      "the warning must say the configured value is still being used")

    def test_equal_values_warn_too_not_just_smaller_ones(self):
        # Equal is the case that matters: a gap of exactly the interval counts
        # every regular throttled write as a break.
        self.assertTrue(mk(appearance_throttle_enabled=True,
                           appearance_min_interval_sec=240,
                           journey_block_break_gap_sec=240).config_notes())

    def test_a_gap_that_can_never_be_reached_is_called_out(self):
        # A break lives INSIDE a stay; a gap at or above the grouping gap (300)
        # ends the stay instead, so no break can ever be reported.
        notes = mk(journey_block_break_gap_sec=300).config_notes()
        self.assertTrue(
            any("ever report a break" in n for n in notes),
            f"expected a note that breaks are unreachable, got {notes}",
        )

    def test_turning_the_throttle_off_removes_the_clash_warning(self):
        # With nothing throttling, there are no regular writes to mistake for
        # breaks, so a small gap is simply correct and must not be nagged about.
        s = mk(appearance_throttle_enabled=False, appearance_min_interval_sec=600,
               journey_block_break_gap_sec=60)
        self.assertEqual(s.config_notes(), [])

    def test_the_notes_are_sentences_an_operator_can_act_on(self):
        for note in mk(appearance_throttle_enabled=True,
                       appearance_min_interval_sec=600).config_notes():
            self.assertGreater(len(note), 60, "a one-word warning is not actionable")
            self.assertIn("s", note)


class StillRefusesRealContradictionsTest(unittest.TestCase):
    """Removing one assertion must not have softened the rest."""

    def test_a_hard_cap_at_or_below_one_page_still_refuses_to_start(self):
        with self.assertRaises(ValueError) as ctx:
            mk(journey_search_hard_cap=500, journey_search_page_size=1000).assert_consistent()
        self.assertIn("JOURNEY_SEARCH_HARD_CAP", str(ctx.exception))

    def test_an_equal_cap_and_page_size_also_refuses(self):
        with self.assertRaises(ValueError):
            mk(journey_search_hard_cap=1000, journey_search_page_size=1000).assert_consistent()


class TheRouteUsesTheConfiguredValueTest(unittest.TestCase):
    """Checked under a non-default value, so it cannot pass by coincidence."""

    def test_the_search_route_counts_breaks_at_exactly_the_configured_gap(self):
        import importlib
        from vms_face.config import settings as live

        before = live.journey_block_break_gap_sec
        try:
            live.journey_block_break_gap_sec = 137          # nothing could derive this
            from vms_face.api.routes import journey as jroute
            importlib.reload(jroute)
            self.assertEqual(
                jroute._BREAK_GAP_SEC, 137,
                f"the route read {jroute._BREAK_GAP_SEC}, not the configured 137 — "
                f"something is adjusting the operator's number",
            )
        finally:
            live.journey_block_break_gap_sec = before
            from vms_face.api.routes import journey as jroute
            importlib.reload(jroute)

    def test_the_configured_value_survives_a_clashing_throttle_interval(self):
        import importlib
        from vms_face.config import settings as live

        gap_before = live.journey_block_break_gap_sec
        iv_before = live.appearance_min_interval_sec
        try:
            live.journey_block_break_gap_sec = 90           # below the interval
            live.appearance_min_interval_sec = 600
            from vms_face.api.routes import journey as jroute
            importlib.reload(jroute)
            self.assertEqual(jroute._BREAK_GAP_SEC, 90,
                             "a clashing interval must not move the operator's gap")
        finally:
            live.journey_block_break_gap_sec = gap_before
            live.appearance_min_interval_sec = iv_before
            from vms_face.api.routes import journey as jroute
            importlib.reload(jroute)


class TheHealthEndpointSurfacesThemTest(unittest.TestCase):
    """A warning only in the log is found after something has gone wrong."""

    def test_healthz_reports_config_warnings(self):
        # Read as a file rather than imported: vms_face.api.main pulls in the
        # video pipeline (PyAV), which is not installed outside the container,
        # and a test that errors on a missing decoder says nothing about the
        # health payload.
        from pathlib import Path
        main_py = Path(__file__).resolve().parents[1] / "api" / "main.py"
        src = main_py.read_text(encoding="utf-8")
        healthz = src[src.index('@app.get("/healthz")'):]
        healthz = healthz[: healthz.index('@app.get("/metrics")')]
        self.assertIn("config_notes()", healthz,
                      "/healthz does not ask settings for its warnings")
        self.assertIn('"config_warnings"', healthz,
                      "/healthz does not return them under a readable key")


if __name__ == "__main__":
    unittest.main()
