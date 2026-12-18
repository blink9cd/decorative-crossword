"""Grouped suite: the `gaps`, `shade` and `preview` argv a session asks for, on a round.

As for `fill_argv`, every case reads the argv back through the crossword's own
parser, so what is pinned is the option the CLI receives.

Entry point assumptions: run by the parent aggregator's `load_tests` hook; the
fixtures import puts every module on `sys.path`, so the file also runs alone.
"""

from __future__ import annotations

import argparse
import dataclasses
import sys
import unittest
from collections.abc import Callable
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cwa_fixtures as fx  # noqa: E402 - bootstraps every import below

import cwa_argv  # noqa: E402 - on sys.path once the fixtures are imported
import cwa_schema  # noqa: E402 - same bootstrap

sys.path.insert(0, str(fx.PROJECT))
import decorative_crossword  # noqa: E402 - the project folder is on sys.path now

#: The project folder every case renders against; never touched.
_FOLDER = Path(fx.TOOL.anchor) / "work" / "My Crossword"

#: The SVG each read writes, inside the folder.
_OUT = _FOLDER / "rounds" / ".draft-x" / "out.svg"

#: The round every case reads.
_SOURCE = Path("rounds/002/grid_source.json")


#: How each read section's settings are put back into a session.
_WITH: dict[
    str, Callable[[cwa_schema.Session, dict[str, cwa_schema.Value]], cwa_schema.Session]
] = {
    "gaps": lambda session, values: dataclasses.replace(session, gaps=values),
    "shade": lambda session, values: dataclasses.replace(session, shade=values),
    "preview": lambda session, values: dataclasses.replace(session, preview=values),
}


def _session(section: str, **changes: cwa_schema.Value) -> cwa_schema.Session:
    """The default session with one bank, a mask, and `section`'s settings changed."""
    session = dataclasses.replace(
        cwa_schema.default_session(), banks=("bank.json",), mask=("..", "..")
    )
    settings = {**getattr(session, section), **changes}
    return _WITH[section](session, settings)


def _parsed(argv: list[str]) -> argparse.Namespace:
    """`argv` as the crossword's parser reads it."""
    return decorative_crossword.build_parser().parse_args(argv)


def _gaps(session: cwa_schema.Session) -> argparse.Namespace:
    """`gaps_argv` for `session` on round 2, parsed."""
    return _parsed(cwa_argv.gaps_argv(session, _FOLDER, round_number=2, out=_OUT))


def _shade(session: cwa_schema.Session) -> argparse.Namespace:
    """`shade_argv` for `session` on round 2, parsed."""
    return _parsed(cwa_argv.shade_argv(session, _FOLDER, round_number=2, out=_OUT))


def _preview(session: cwa_schema.Session) -> argparse.Namespace:
    """`preview_argv` for `session` on round 2, parsed."""
    return _parsed(cwa_argv.preview_argv(session, _FOLDER, round_number=2, out=_OUT))


class TestGapsArgv(unittest.TestCase):
    """`gaps` reads the round, the banks, the mask, and every gaps setting."""

    def test_the_round_banks_and_mask(self) -> None:
        args = _gaps(_session("gaps"))
        self.assertEqual(args.command, "gaps")
        self.assertEqual(args.source, _SOURCE)
        self.assertEqual(args.bank, [Path("bank.json")])
        self.assertEqual(args.mask, Path("shape.txt"))
        self.assertEqual(args.out, Path("rounds/.draft-x/out.svg"))

    def test_every_setting(self) -> None:
        args = _gaps(
            _session(
                "gaps",
                words=("w.txt",),
                phrases=("p.txt",),
                include_absorbing=True,
                top=3,
                cell=20,
                empty_blocks=True,
            )
        )
        self.assertEqual(
            (args.words, args.phrases, args.include_absorbing, args.top, args.cell),
            ([Path("w.txt")], [Path("p.txt")], True, 3, 20),
        )
        self.assertTrue(args.empty_blocks)

    def test_empty_blocks_off_passes_no_flag(self) -> None:
        self.assertIsNone(_gaps(_session("gaps", empty_blocks=False)).empty_blocks)

    def test_no_mask_and_no_bank_pass_neither(self) -> None:
        session = dataclasses.replace(_session("gaps"), banks=(), mask=())
        args = _gaps(session)
        self.assertEqual((args.bank, args.mask), (None, None))

    def test_every_gaps_key_has_an_option(self) -> None:
        self.assertEqual(set(cwa_argv.GAPS_OPTIONS), set(cwa_schema.SECTIONS["gaps"]))


class TestShadeArgv(unittest.TestCase):
    """`shade` reads the round and one word, drawn, or a list, ranked."""

    def test_one_word_is_drawn(self) -> None:
        args = _shade(
            _session("shade", word="ROSE", exclude_grid_answers=True, empty_blocks=True)
        )
        self.assertEqual((args.source, args.word, args.words), (_SOURCE, "ROSE", None))
        self.assertEqual(args.out, Path("rounds/.draft-x/out.svg"))
        self.assertTrue(args.exclude_grid_answers)
        self.assertTrue(args.empty_blocks)

    def test_a_list_is_ranked_and_not_drawn(self) -> None:
        args = _shade(_session("shade", words="w.txt", min_length=4, top=2))
        self.assertEqual(
            (args.words, args.out, args.min_length, args.top),
            (Path("w.txt"), None, 4, 2),
        )

    def test_a_word_list_beside_the_folder_stays_absolute(self) -> None:
        outside = _FOLDER.parent / "lists" / "w.txt"
        args = _shade(_session("shade", words=str(outside)))
        self.assertEqual(args.words, outside)

    def test_every_shade_key_has_an_option(self) -> None:
        self.assertEqual(set(cwa_argv.SHADE_OPTIONS), set(cwa_schema.SECTIONS["shade"]))


class TestPreviewArgv(unittest.TestCase):
    """`preview` reads the round and draws it with the preview settings."""

    def test_every_setting(self) -> None:
        args = _preview(
            _session("preview", cell=30, empty_blocks=True, features=("ROSE", "VOW"))
        )
        self.assertEqual(
            (args.source, args.cell, args.empty_blocks, args.feature),
            (_SOURCE, 30, True, ["ROSE", "VOW"]),
        )

    def test_every_preview_key_has_an_option(self) -> None:
        self.assertEqual(
            set(cwa_argv.PREVIEW_OPTIONS), set(cwa_schema.SECTIONS["preview"])
        )


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
