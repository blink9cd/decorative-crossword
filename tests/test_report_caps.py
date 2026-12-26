"""Tests for cw_report's list caps on large banks (unplaced and dropped entries).

Entry point assumptions: run through `test_decorative_crossword.py`'s
`load_tests` hook, which puts the project root and `src/` on `sys.path`.
"""

import unittest

import cw_bank
import cw_report

from tests.report_fixtures import line as _line
from tests.report_fixtures import make_bank as _bank
from tests.report_fixtures import make_config as _config
from tests.report_fixtures import make_outcome as _outcome


class TestReportCaps(unittest.TestCase):
    """Unplaced and dropped lists cap output while naming total and omitted counts."""

    def test_caps_unplaced_answers_with_total_and_omitted_count(self) -> None:
        limit = cw_report.MAX_UNPLACED_SHOWN
        extra = 12
        entries = (cw_bank.BankEntry("CAT", None, None),) + tuple(
            cw_bank.BankEntry(f"WORD{chr(65 + i // 26)}{chr(65 + i % 26)}", None, None)
            for i in range(limit + extra)
        )
        bank = cw_bank.Bank(themes={}, entries=entries)
        config = _config(min_themes=0)
        text = cw_report.render_report(
            _outcome(("CAT", "...", "..."), bank=bank, config=config), bank, config, []
        )
        self.assertEqual(
            _line(text, "Unplaced answers"),
            f"Unplaced answers ({limit + extra}, showing {limit} of {limit + extra}):",
        )
        self.assertEqual(
            _line(text, "  ... and "),
            f"  ... and {extra} more unplaced answers not shown",
        )
        listed = [
            row
            for row in text.splitlines()
            if row.startswith("  WORD") and "letters," in row
        ]
        self.assertEqual(len(listed), limit)

    def test_caps_dropped_entries_with_total_and_omitted_count(self) -> None:
        limit = cw_report.MAX_DROPPED_SHOWN
        dropped = [
            (f"DROP{chr(65 + i // 26)}{chr(65 + i % 26)}", "matched --excluded-terms")
            for i in range(limit + 5)
        ]
        text = cw_report.render_report(_outcome(), _bank(), _config(), dropped)
        self.assertEqual(
            _line(text, "Dropped by"),
            f"Dropped by --excluded-terms ({limit + 5}, showing {limit} of {limit + 5}):",
        )
        self.assertEqual(
            _line(text, "  ... and "),
            "  ... and 5 more dropped entries not shown",
        )

    def test_caps_declared_themes_with_total_and_omitted_count(self) -> None:
        limit = cw_report.MAX_THEMES_SHOWN
        extra = 7
        themes = {
            f"t{i:03d}": cw_bank.ThemeInfo(f"Theme {i:03d}", "")
            for i in range(limit + extra)
        }
        bank = cw_bank.Bank(
            themes=themes,
            entries=(cw_bank.BankEntry("CAT", "t000", None),),
        )
        config = _config(min_themes=1, min_entries_per_theme=1)
        text = cw_report.render_report(
            _outcome(("CAT", "...", "..."), bank=bank, config=config), bank, config, []
        )
        self.assertEqual(
            _line(text, "Themes (floor"),
            f"Themes (floor 1 per theme, showing {limit} of {limit + extra}):",
        )
        self.assertEqual(
            _line(text, "  ... and "),
            f"  ... and {extra} more themes not shown",
        )
        self.assertIn(
            f"1 of {limit + extra} declared themes reach the floor - floor met.",
            text,
        )


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
