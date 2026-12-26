"""Tests for cw_report_remedy's GUI-oriented remedy lines.

The CLI remedy lines keep exact `--flag` names for terminal users; the GUI
remedy helper computes its lines from the same outcomes and exact arithmetic
while naming app controls and the in-app source grid editor instead of raw CLI
options or `--source`.
"""

from __future__ import annotations

import unittest

import cw_feature
import cw_report_remedy

from tests.report_fixtures import make_bank as _bank
from tests.report_fixtures import make_config as _config
from tests.report_fixtures import make_outcome as _outcome

_TWO_TWOS = ("CA.", "...", "WE.")
_CAP = 25


class TestGuiRemedyLines(unittest.TestCase):
    """GUI remedies avoid raw CLI flags and mirror the exact numeric bounds."""

    def test_conforming_grid_has_no_gui_remedies(self) -> None:
        self.assertEqual(
            cw_report_remedy.gui_remedy_lines(_outcome(), _bank(), _config()), []
        )

    def test_preflight_refusal_has_no_gui_remedies(self) -> None:
        config = _config(min_themes=3, min_entries_per_theme=3)
        refusal = cw_report_remedy.cw_search.SearchOutcome(
            rows=("...", "...", "..."),
            placed=(),
            conforming=False,
            missed=("not enough themes",),
            steps=0,
        )
        self.assertEqual(
            cw_report_remedy.gui_remedy_lines(refusal, _bank(), config), []
        )

    def test_density_ceiling_and_resize_use_gui_labels(self) -> None:
        config = _config(max_blocked=20.0, min_themes=0)
        lines = cw_report_remedy.gui_remedy_lines(
            _outcome(("CAT", "O..", "W.."), config=config), _bank(), config
        )
        self.assertEqual(
            lines,
            [
                "raise Maximum blocked % to 44.5 or higher, or shrink "
                "Grid height override / Grid width override"
            ],
        )
        self.assertFalse(any("--" in line for line in lines))

    def test_density_floor_uses_gui_label_rounded_down(self) -> None:
        config = _config(rows=4, cols=4, min_blocked=30.0, min_themes=0)
        rows = ("CATS", "O...", "WEST", "SEED")
        lines = cw_report_remedy.gui_remedy_lines(
            _outcome(rows, config=config), _bank(), config
        )
        self.assertEqual(lines, ["lower Minimum blocked % to 18.7 or lower"])

    def test_theme_and_two_letter_knobs_use_gui_labels(self) -> None:
        config = _config(min_entries_per_theme=3, max_blocked=95.0, max_two_letter=1)
        lines = cw_report_remedy.gui_remedy_lines(
            _outcome(_TWO_TWOS, config=config), _bank(), config
        )
        self.assertIn(
            "lower Minimum themes to 0, or lower Entries per theme, or add "
            "themed answers to the bank",
            lines,
        )
        self.assertIn(
            "raise Two-letter cap to 2 or higher, or raise Time budget or Max steps",
            lines,
        )
        self.assertFalse(any("--" in line for line in lines))

    def test_feature_and_stray_knobs_use_gui_labels(self) -> None:
        config = _config(
            rows=_CAP,
            cols=10,
            start=("C..", "...", "..Q"),
            features=(cw_feature.Feature("PIE", None),),
            min_themes=0,
            max_blocked=100.0,
        )
        lines = cw_report_remedy.gui_remedy_lines(
            _outcome(("CAT", "O..", "W.Q"), config=config), _bank(), config
        )
        self.assertIn(
            "place PIE by raising Time budget or Max steps, or grow Grid width override",
            lines,
        )
        self.assertIn(
            "add a bank answer that crosses (2, 2), or remove that letter in "
            "Edit source grid",
            lines,
        )
        self.assertFalse(any("--" in line for line in lines))

    def test_empty_grid_with_no_features_or_strays_has_no_gui_remedies(self) -> None:
        config = _config()
        lines = cw_report_remedy.gui_remedy_lines(
            _outcome(("...", "...", "..."), config=config), _bank(), config
        )
        self.assertEqual(lines, [])

    def test_masked_grid_omits_resize_clauses_in_gui_remedies(self) -> None:
        config = _config(
            feature="PIE",
            max_blocked=20.0,
            min_themes=0,
            masked=frozenset({(2, 2)}),
            mask_size=(3, 3),
        )
        lines = cw_report_remedy.gui_remedy_lines(
            _outcome(("CAT", "O..", "W.."), config=config), _bank(), config
        )
        self.assertEqual(
            lines,
            [
                "raise Maximum blocked % to 37.5 or higher",
                "place PIE by raising Time budget or Max steps",
            ],
        )


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
