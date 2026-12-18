"""Grouped suite: the accessors a caller reads a run's structured result through.

The Dock app's backend shows a run's report as text and its findings as cells,
and the cells must come from the objects the report was rendered from, never
from the report's prose. These are those objects' public doors:

- `run_fill` and `run_gaps` hand an observer the outcome and the configuration
  their report was rendered from;
- `cw_accept.located_misses` pairs each miss sentence that names cells with them;
- `cw_gaps_report.pattern_groups` is every group of gaps the `gaps` report lists;
- `cw_shade_report.shown_candidates` is the ranked candidates a `shade` report lists.

Entry point assumptions: run through `test_decorative_crossword.py`'s
`load_tests` hook, which puts the project root and `src/` on `sys.path`.
"""

import argparse
import json
import tempfile
from pathlib import Path

import cw_accept
import cw_commands
import cw_config
import cw_gaps
import cw_gaps_command
import cw_gaps_report
import cw_grid
import cw_search
import cw_shade
import cw_shade_report
import decorative_crossword
from tests import cli_fixtures
from tests.search_fixtures import config as _config
from tests.search_fixtures import one_theme_bank
from tests.search_fixtures import pin as _pin

#: Three gap tiers on one grid: COD pays `C?D`, nothing pays `A?O` or `T?G`.
_GAPS_ROWS = ("CAT.", "....", "DOG.")

#: The vocabulary that makes `C?D` ready.
_GAPS_VOCABULARY = frozenset({"CAT", "DOG", "COD"})


#: A bank holding the answers the located-miss grids use.
_BANK = one_theme_bank(["CAT", "DOG"])


def _gaps_config(
    *, top: int = 0, include_absorbing: bool = False
) -> cw_config.GapsConfig:
    """A `gaps` configuration with the given cap and absorbing switch."""
    return cw_config.GapsConfig(
        top=top, include_absorbing=include_absorbing, cell=48, masked=frozenset()
    )


class TestLocatedMisses(cli_fixtures.QuietCase):
    """Each miss sentence that names cells comes with them, worded as the miss list."""

    def test_a_stray_letter_names_its_cell(self) -> None:
        rows = ("CAT", "...", "..Q")
        config = _config(rows=3, cols=3, start=rows)
        located = dict(cw_accept.located_misses(rows, config))
        missed = cw_accept.missed_constraints(rows, _BANK, config)
        stray = next(reason for reason in missed if "Q" in reason)
        self.assertEqual(located[stray], ((2, 2),))

    def test_a_pin_not_held_names_its_run(self) -> None:
        rows = ("CAT", "...", "...")
        config = _config(rows=3, cols=3, features=(_pin("DOG", 2, 0, cw_grid.ACROSS),))
        located = cw_accept.located_misses(rows, config)
        self.assertEqual(len(located), 1)
        reason, cells = located[0]
        self.assertIn(reason, cw_accept.missed_constraints(rows, _BANK, config))
        self.assertEqual(cells, ((2, 0), (2, 1), (2, 2)))

    def test_a_bare_feature_missing_has_no_cells(self) -> None:
        rows = ("CAT", "...", "...")
        config = _config(rows=3, cols=3, feature="DOG")
        self.assertEqual(
            [cells for _, cells in cw_accept.located_misses(rows, config)], [()]
        )

    def test_a_held_pin_and_no_source_name_nothing(self) -> None:
        rows = ("CAT", "...", "...")
        config = _config(rows=3, cols=3, features=(_pin("CAT", 0, 0, cw_grid.ACROSS),))
        self.assertEqual(cw_accept.located_misses(rows, config), ())


class TestPatternGroups(cli_fixtures.QuietCase):
    """Every group of gaps the `gaps` report lists, with the gaps in it."""

    def _search(self) -> cw_gaps.GapSearch:
        """The search the three-tier grid gives."""
        return cw_gaps.search_gaps(_GAPS_ROWS, _GAPS_VOCABULARY)

    def test_every_listed_gap_is_in_one_group(self) -> None:
        search, config = self._search(), _gaps_config()
        groups = cw_gaps_report.pattern_groups(search, config)
        cells = [
            (member.candidate.row, member.candidate.col)
            for _, members in groups
            for member in members
        ]
        self.assertEqual(
            sorted(cells), sorted(cw_gaps_report.marked_cells(search, config))
        )

    def test_each_needed_pattern_is_a_report_line(self) -> None:
        search, config = self._search(), _gaps_config()
        report = cw_gaps_report.render_report(_GAPS_ROWS, search, config, ())
        for patterns, members in cw_gaps_report.pattern_groups(search, config):
            if members[0].new_words:
                self.assertIn(f"  {cw_gaps_report.pattern_text(patterns)} - ", report)

    def test_the_cap_drops_groups_as_the_report_does(self) -> None:
        search, config = self._search(), _gaps_config(top=1)
        groups = cw_gaps_report.pattern_groups(search, config)
        self.assertEqual(sum(len(members) for _, members in groups), 1)

    def test_absorbing_gaps_are_grouped_only_when_listed(self) -> None:
        search = self._search()
        hidden = cw_gaps_report.pattern_groups(search, _gaps_config())
        shown = cw_gaps_report.pattern_groups(
            search, _gaps_config(include_absorbing=True)
        )
        self.assertGreater(len(shown), len(hidden))

    def test_a_pattern_is_written_as_the_report_writes_it(self) -> None:
        self.assertEqual(cw_gaps_report.pattern_text(("?R", "?I")), "?R + ?I")


class TestShownCandidates(cli_fixtures.QuietCase):
    """The ranked candidates a `shade --words` report lists, capped as it caps them."""

    def _result(self) -> cw_shade.HiddenWordSearch:
        """Two candidates the grid spells."""
        return cw_shade.search_hidden_words(
            ("CAT", "DOG"),
            ["CAT", "DOG", "COG"],
            min_length=3,
            exclude_grid_answers=False,
        )

    def test_zero_lists_every_candidate(self) -> None:
        result = self._result()
        self.assertEqual(cw_shade_report.shown_candidates(result, 0), result.candidates)

    def test_a_cap_keeps_the_best(self) -> None:
        result = self._result()
        self.assertEqual(
            cw_shade_report.shown_candidates(result, 1), result.candidates[:1]
        )


class TestObservers(cli_fixtures.QuietCase):
    """`run_fill` and `run_gaps` show an observer what their report was rendered from."""

    def test_fill_hands_over_the_outcome_as_written(self) -> None:
        seen: list[tuple[cw_search.SearchOutcome, cw_config.FillConfig]] = []
        with tempfile.TemporaryDirectory() as folder:
            space = cli_fixtures.Workspace(folder)
            args = decorative_crossword.build_parser().parse_args(space.fill())
            code = cw_commands.run_fill(
                args, observe=lambda outcome, config: seen.append((outcome, config))
            )
            self.assertEqual(code, 0)
            self.assertEqual(len(seen), 1)
            self.assertEqual(list(seen[0][0].rows), space.rows())
            self.assertTrue(seen[0][0].conforming)
            self.assertEqual(seen[0][1].seed, 7)

    def test_a_refused_fill_hands_over_nothing(self) -> None:
        seen: list[object] = []
        with tempfile.TemporaryDirectory() as folder:
            space = cli_fixtures.Workspace(folder)
            args = decorative_crossword.build_parser().parse_args(
                space.fill("--feature", "NOTINBANK")
            )
            code = cw_commands.run_fill(args, observe=lambda *pair: seen.append(pair))
            self.assertEqual((code, seen), (2, []))

    def test_fill_without_an_observer_runs_as_before(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            space = cli_fixtures.Workspace(folder)
            args = decorative_crossword.build_parser().parse_args(space.fill())
            self.assertEqual(cw_commands.run_fill(args), 0)

    def _gaps_args(self, folder: str, *extra: str) -> argparse.Namespace:
        """Parsed `gaps` arguments for the three-tier grid in `folder`."""
        source = Path(folder) / "grid_source.json"
        source.write_text(
            json.dumps({"rows": list(_GAPS_ROWS), "themes": {}, "clues": {}}),
            encoding="utf-8",
            newline="\n",
        )
        return decorative_crossword.build_parser().parse_args(
            ["gaps", "--source", str(source), *extra]
        )

    def test_gaps_hands_over_its_search(self) -> None:
        seen: list[tuple[cw_gaps.GapSearch, cw_config.GapsConfig]] = []
        with tempfile.TemporaryDirectory() as folder:
            args = self._gaps_args(folder, "--top", "3")
            code = cw_gaps_command.run_gaps(
                args, observe=lambda search, config: seen.append((search, config))
            )
        self.assertEqual(code, 0)
        self.assertEqual(len(seen), 1)
        self.assertEqual(seen[0][1].top, 3)
        self.assertEqual(seen[0][0].analysis, cw_gaps.analyze_grid(_GAPS_ROWS))

    def test_a_refused_gaps_hands_over_nothing(self) -> None:
        seen: list[object] = []
        with tempfile.TemporaryDirectory() as folder:
            args = self._gaps_args(folder, "--top", "-1")
            code = cw_gaps_command.run_gaps(
                args, observe=lambda *pair: seen.append(pair)
            )
        self.assertEqual((code, seen), (2, []))

    def test_gaps_without_an_observer_runs_as_before(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            self.assertEqual(cw_gaps_command.run_gaps(self._gaps_args(folder)), 0)
