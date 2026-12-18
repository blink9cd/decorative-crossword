"""Grouped suite: `fill_argv`, the exact `fill` command line a session asks for.

Every case reads the argv back through the crossword's own parser, so what is
pinned is the option the CLI actually receives, not a string this suite
expects.

Entry point assumptions: run by the parent aggregator's `load_tests` hook; the
fixtures import puts every module on `sys.path`, so the file also runs alone.
"""

from __future__ import annotations

import argparse
import dataclasses
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cwa_fixtures as fx  # noqa: E402 - bootstraps every import below

import cwa_argv  # noqa: E402 - on sys.path once the fixtures are imported
import cwa_schema  # noqa: E402 - same bootstrap

sys.path.insert(0, str(fx.PROJECT))
import decorative_crossword  # noqa: E402 - the project folder is on sys.path now

#: The project folder every case renders against; never touched.
_FOLDER = Path(fx.TOOL.anchor) / "work" / "My Crossword"

_OUT = _FOLDER / "rounds" / "003" / "grid_source.json"
_PREVIEW = _FOLDER / "rounds" / "003" / "preview.svg"


def _argv(session: cwa_schema.Session, source_round: int | None = None) -> list[str]:
    """`fill_argv` for `session` with the suite's own outputs."""
    return cwa_argv.fill_argv(
        session, _FOLDER, source_round=source_round, out=_OUT, preview=_PREVIEW
    )


def _parsed(
    session: cwa_schema.Session, source_round: int | None = None
) -> argparse.Namespace:
    """The argv for `session`, as the crossword's parser reads it."""
    return decorative_crossword.build_parser().parse_args(_argv(session, source_round))


def _base() -> cwa_schema.Session:
    """The default session with the one bank `fill` requires."""
    return dataclasses.replace(cwa_schema.default_session(), banks=("bank.json",))


def _fill(**changes: cwa_schema.Value) -> cwa_schema.Session:
    """The base session with `changes` made to its fill settings."""
    session = _base()
    return dataclasses.replace(session, fill={**session.fill, **changes})


class TestEveryFillKey(unittest.TestCase):
    """One case per session `fill` key, each asserting the option the CLI reads."""

    def _reads(
        self, key: str, value: cwa_schema.Value, expected: object = None
    ) -> None:
        args = _parsed(_fill(**{key: value}))
        self.assertEqual(getattr(args, key), value if expected is None else expected)

    def test_seed(self) -> None:
        self._reads("seed", 77)

    def test_rows(self) -> None:
        self._reads("rows", 9)

    def test_cols(self) -> None:
        self._reads("cols", 11)

    def test_min_blocked(self) -> None:
        self._reads("min_blocked", 12.5)

    def test_max_blocked(self) -> None:
        self._reads("max_blocked", 61.25)

    def test_min_themes(self) -> None:
        self._reads("min_themes", 0)

    def test_min_entries_per_theme(self) -> None:
        self._reads("min_entries_per_theme", 4)

    def test_time_budget(self) -> None:
        self._reads("time_budget", 0.0)

    def test_max_steps(self) -> None:
        self._reads("max_steps", 50000)

    def test_max_two_letter(self) -> None:
        self._reads("max_two_letter", 0)

    def test_look_ahead(self) -> None:
        self._reads("look_ahead", 40)

    def test_prefer(self) -> None:
        self._reads("prefer", ("ROSE", "LILY"), ["ROSE", "LILY"])

    def test_prefer_symmetry(self) -> None:
        self._reads("prefer_symmetry", "left-right")

    def test_island_letters(self) -> None:
        self._reads("island_letters", "AEI")

    def test_phrases(self) -> None:
        self._reads(
            "phrases", ("p.txt", "/abs/q.txt"), [Path("p.txt"), Path("/abs/q.txt")]
        )

    def test_excluded_terms(self) -> None:
        self._reads("excluded_terms", "terms.txt", Path("terms.txt"))

    def test_absorb_entries(self) -> None:
        self._reads("absorb_entries", True)

    def test_empty_blocks(self) -> None:
        self._reads("empty_blocks", True)

    def test_every_fill_key_has_an_option(self) -> None:
        self.assertEqual(
            set(cwa_argv.FILL_OPTIONS), set(cwa_schema.default_session().fill)
        )


class TestUnsetValues(unittest.TestCase):
    """A null, false or empty setting passes no option, so the CLI's default holds."""

    def test_the_default_session_passes_only_numbers_with_defaults(self) -> None:
        args = _parsed(_base())
        self.assertIsNone(args.rows)
        self.assertIsNone(args.prefer)
        self.assertIsNone(args.absorb_entries)
        self.assertIsNone(args.mask)
        self.assertIsNone(args.feature)
        self.assertIsNone(args.source)

    def test_a_value_that_looks_like_an_option_stays_a_value(self) -> None:
        args = _parsed(_fill(prefer=("-ROSE",), max_steps=-1))
        self.assertEqual(args.prefer, ["-ROSE"])
        self.assertEqual(args.max_steps, -1)


class TestSessionWideOptions(unittest.TestCase):
    """Banks, the mask, pins, the outputs and the source round."""

    def test_banks_outputs_and_mask_are_relative_to_the_folder(self) -> None:
        session = cwa_schema.parse_session(fx.sample_session_payload())
        args = _parsed(session)
        self.assertEqual(args.bank, [Path("../../samples/heart_mask/bank.json")])
        self.assertEqual(args.out, Path("rounds/003/grid_source.json"))
        self.assertEqual(args.preview, Path("rounds/003/preview.svg"))
        self.assertEqual(args.mask, Path("shape.txt"))

    def test_pins_become_features(self) -> None:
        session = cwa_schema.parse_session(fx.sample_session_payload())
        self.assertEqual(_parsed(session).feature, ["PROMISE@1,5,down", "ROSE"])

    def test_a_source_round_names_its_grid(self) -> None:
        args = _parsed(_base(), source_round=2)
        self.assertEqual(args.source, Path("rounds/002/grid_source.json"))

    def test_the_argv_starts_at_the_subcommand(self) -> None:
        self.assertEqual(_argv(_base())[0], "fill")


class TestCliScript(unittest.TestCase):
    """The crossword's entry point is found from where its modules were imported."""

    def test_it_is_the_project_entry_point(self) -> None:
        self.assertEqual(cwa_argv.cli_script(), fx.PROJECT / "decorative_crossword.py")


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
