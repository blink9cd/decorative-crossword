"""Grouped suite: the schema 1 session, read from JSON and written back.

Entry point assumptions: run by the parent aggregator's `load_tests` hook; the
fixtures import puts every module on `sys.path`, so the file also runs alone.
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cwa_fixtures as fx  # noqa: E402 - bootstraps every import below

import cw_config  # noqa: E402 - on sys.path once the fixtures are imported
import cwa_errors  # noqa: E402 - same bootstrap
import cwa_schema  # noqa: E402 - same bootstrap


def _with(section: str, key: str, value: object) -> dict[str, object]:
    """The sample session with one setting replaced."""
    payload = fx.sample_session_payload()
    settings = payload[section]
    assert isinstance(settings, dict)
    settings[key] = value
    return payload


class TestReadingTheSample(unittest.TestCase):
    """The app's sample session reads, and writes back as it was."""

    def test_round_trip_is_the_identity(self) -> None:
        payload = fx.sample_session_payload()
        session = cwa_schema.parse_session(payload)
        self.assertEqual(cwa_schema.session_to_json(session), payload)

    def test_pins_keep_their_anchor_or_its_absence(self) -> None:
        session = cwa_schema.parse_session(fx.sample_session_payload())
        placed, free = session.pins
        self.assertEqual((placed.answer, placed.row, placed.col), ("PROMISE", 1, 5))
        self.assertEqual(placed.direction, "down")
        self.assertIsNone(free.row)


class TestDefaults(unittest.TestCase):
    """Defaults come from cw_config at run time; a missing key takes its default."""

    def test_a_bare_session_takes_every_default(self) -> None:
        session = cwa_schema.parse_session({"schema": 1})
        self.assertEqual(session, cwa_schema.default_session())

    def test_defaults_are_read_from_cw_config(self) -> None:
        session = cwa_schema.default_session()
        self.assertEqual(session.fill["min_blocked"], cw_config.DEFAULTS["min_blocked"])
        self.assertEqual(session.fill["look_ahead"], cw_config.DEFAULTS["look_ahead"])
        self.assertEqual(session.shade["min_length"], cw_config.DEFAULTS["min_length"])
        self.assertEqual(session.preview["cell"], cw_config.DEFAULTS["cell"])

    def test_gaps_and_shade_draw_blocks_by_default(self) -> None:
        session = cwa_schema.default_session()
        self.assertEqual(
            (session.gaps["empty_blocks"], session.shade["empty_blocks"]),
            (False, False),
        )

    def test_gaps_and_shade_read_empty_blocks(self) -> None:
        for section in ("gaps", "shade"):
            with self.subTest(section=section):
                session = cwa_schema.parse_session(_with(section, "empty_blocks", True))
                self.assertIs(getattr(session, section)["empty_blocks"], True)

    def test_a_changed_default_is_picked_up(self) -> None:
        changed = dict(cw_config.DEFAULTS, top=7)
        with mock.patch.object(cw_config, "DEFAULTS", changed):
            self.assertEqual(cwa_schema.default_session().gaps["top"], 7)

    def test_an_option_without_a_default_is_null(self) -> None:
        session = cwa_schema.default_session()
        self.assertIsNone(session.fill["rows"])
        self.assertIsNone(session.shade["word"])

    def test_an_int_float_setting_reads_as_a_float(self) -> None:
        session = cwa_schema.parse_session(_with("fill", "min_blocked", 20))
        self.assertEqual(session.fill["min_blocked"], 20.0)
        self.assertIsInstance(session.fill["min_blocked"], float)


class TestRefusals(unittest.TestCase):
    """Each malformed session is a RequestError naming the field at fault."""

    def _refused(self, payload: object, words: str) -> None:
        with self.assertRaises(cwa_errors.RequestError) as caught:
            cwa_schema.parse_session(payload)
        self.assertIn(words, str(caught.exception))

    def test_not_an_object(self) -> None:
        self._refused([], "object")

    def test_another_schema(self) -> None:
        self._refused({"schema": 2}, "schema")

    def test_an_unknown_top_level_key(self) -> None:
        self._refused({"schema": 1, "extra": 1}, "extra")

    def test_an_unknown_setting(self) -> None:
        self._refused(_with("fill", "speed", 1), "speed")

    def test_a_section_that_is_not_an_object(self) -> None:
        self._refused({"schema": 1, "gaps": []}, "gaps")

    def test_a_bool_where_an_int_belongs(self) -> None:
        self._refused(_with("fill", "seed", True), "fill.seed")

    def test_text_where_a_nullable_int_belongs(self) -> None:
        self._refused(_with("fill", "rows", "9"), "fill.rows")

    def test_a_non_finite_or_overflowing_float(self) -> None:
        self._refused(_with("fill", "time_budget", 10**400), "fill.time_budget")
        self._refused(_with("fill", "time_budget", "1"), "fill.time_budget")

    def test_text_where_a_bool_belongs(self) -> None:
        self._refused(_with("fill", "empty_blocks", "yes"), "fill.empty_blocks")

    def test_an_unknown_symmetry(self) -> None:
        self._refused(_with("fill", "prefer_symmetry", "spiral"), "prefer_symmetry")

    def test_a_symmetry_given_as_a_list_or_an_object(self) -> None:
        values: tuple[object, ...] = ([], {})
        for value in values:
            with self.subTest(value=value):
                self._refused(
                    _with("fill", "prefer_symmetry", value), "prefer_symmetry"
                )

    def test_a_direction_given_as_a_list(self) -> None:
        pin = {"answer": "ROSE", "row": 1, "col": 1, "dir": ["down"]}
        self._refused({"schema": 1, "pins": [pin]}, "pins[0].dir")

    def test_an_answer_holding_the_anchor_mark(self) -> None:
        pin = {"answer": "ROSE@1,1,down", "row": None, "col": None, "dir": None}
        self._refused({"schema": 1, "pins": [pin]}, "pins[0].answer")

    def test_unknown_keys_with_a_newline_are_quoted_on_one_line(self) -> None:
        for payload in ({"schema": 1, "a\nb": 1}, _with("fill", "a\nb", 1)):
            with (
                self.subTest(payload=payload),
                self.assertRaises(cwa_errors.RequestError) as caught,
            ):
                cwa_schema.parse_session(payload)
            self.assertNotIn("\n", str(caught.exception))

    def test_an_empty_text_setting(self) -> None:
        self._refused(_with("shade", "word", ""), "shade.word")

    def test_a_list_setting_holding_a_number(self) -> None:
        self._refused(_with("fill", "prefer", [1]), "fill.prefer")

    def test_a_list_setting_that_is_not_a_list(self) -> None:
        self._refused(_with("fill", "phrases", "p.txt"), "fill.phrases")

    def test_text_holding_a_nul(self) -> None:
        self._refused(_with("fill", "island_letters", "A\x00"), "island_letters")

    def test_text_holding_a_lone_surrogate(self) -> None:
        self._refused(_with("fill", "island_letters", "\ud800"), "island_letters")

    def test_banks_that_are_not_a_list(self) -> None:
        self._refused({"schema": 1, "banks": "b.json"}, "banks")

    def test_a_mask_row_that_is_not_text(self) -> None:
        self._refused({"schema": 1, "mask": [3]}, "mask")

    def test_a_negative_current_round(self) -> None:
        self._refused({"schema": 1, "current_round": -1}, "current_round")

    def test_pins_that_are_not_a_list(self) -> None:
        self._refused({"schema": 1, "pins": {}}, "pins")

    def test_a_pin_that_is_not_an_object(self) -> None:
        self._refused({"schema": 1, "pins": ["ROSE"]}, "pins[0]")

    def test_a_pin_with_wrong_keys(self) -> None:
        self._refused({"schema": 1, "pins": [{"answer": "ROSE"}]}, "pins[0]")

    def test_a_pin_half_anchored(self) -> None:
        pin = {"answer": "ROSE", "row": 1, "col": None, "dir": None}
        self._refused({"schema": 1, "pins": [pin]}, "pins[0]")

    def test_a_pin_in_an_unknown_direction(self) -> None:
        pin = {"answer": "ROSE", "row": 1, "col": 1, "dir": "up"}
        self._refused({"schema": 1, "pins": [pin]}, "pins[0].dir")

    def test_a_pin_at_a_negative_cell(self) -> None:
        pin = {"answer": "ROSE", "row": -1, "col": 1, "dir": "down"}
        self._refused({"schema": 1, "pins": [pin]}, "pins[0].row")


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
