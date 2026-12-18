"""Grouped suite: `gaps`, `shade` and `preview`, each run on a round `fill` wrote.

None of the three makes a round: each answers its SVG in the reply and leaves
the project folder's rounds as they were.

Entry point assumptions: run by the parent aggregator's `load_tests` hook; the
fixtures import puts every module on `sys.path`, so the file also runs alone.
"""

from __future__ import annotations

import json
import re
import sys
import unittest
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cwa_fixtures as fx  # noqa: E402 - bootstraps every import below

import cwa_envelope  # noqa: E402 - on sys.path once the fixtures are imported
import cwa_errors  # noqa: E402 - same bootstrap
import cwa_run_actions as run  # noqa: E402 - same bootstrap
import cwa_session  # noqa: E402 - same bootstrap

#: The SVG's own size, which `--cell` scales.
_VIEW_BOX = re.compile(r'viewBox="([^"]+)"')

#: Where the shade report prints its cells as JSON.
_PASTE_FORM = re.compile(r"Paste form: (\[.*\])")


def _listed(answer: cwa_envelope.Answer, key: str) -> list[Any]:
    """The list `answer.result[key]` holds, checked to be one."""
    value = answer.result[key]
    assert isinstance(value, list)
    return value


def _view_box(svg: object) -> str:
    """The SVG's viewBox attribute."""
    assert isinstance(svg, str)
    found = _VIEW_BOX.search(svg)
    assert found is not None
    return found.group(1)


class ReadCase(fx.FolderCase):
    """A copy of the heart sample holding round 1, and a way to read it."""

    def setUp(self) -> None:
        """Copy the sample and fill its first round."""
        super().setUp()
        self.folder = self.sample_project()
        self.session = fx.fast_session()
        filled = run.fill(fx.run_request("fill", self.folder, self.session))
        assert filled.exit == 0

    def act(
        self, action: str, number: int = 1, **sections: dict[str, object]
    ) -> cwa_envelope.Answer:
        """Run `action` on round `number`, with `sections`' settings changed."""
        session = json.loads(json.dumps(self.session))
        for name, changes in sections.items():
            session[name].update(changes)
        request = fx.run_request(action, self.folder, session, round=number)
        handler = {"gaps": run.gaps, "shade": run.shade, "preview": run.preview}[action]
        return handler(request)

    def assert_rounds_unchanged(self) -> None:
        """Round 1 alone, holding its four files, and no draft beside it."""
        self.assertEqual(cwa_session.round_numbers(self.folder), [1])
        self.assertEqual(
            sorted(p.name for p in (self.folder / "rounds").iterdir()), ["001"]
        )


class TestGaps(ReadCase):
    """`gaps` answers every pattern group its report lists, with the cells."""

    def test_every_group_is_a_report_line(self) -> None:
        answer = self.act("gaps")
        self.assertEqual(answer.exit, 0)
        groups = _listed(answer, "gaps")
        self.assertGreater(len(groups), 0)
        for group in groups:
            with self.subTest(pattern=group["pattern"]):
                self.assertEqual(sorted(group), ["cells", "new_answers", "pattern"])
                self.assertIn(group["new_answers"], (0, 1, 2))
                cells = ", ".join(f"({row}, {col})" for row, col in group["cells"])
                if group["new_answers"]:
                    self.assertIn(f"  {group['pattern']} - ", answer.report)
                    self.assertIn(cells, answer.report)

    def test_it_reads_the_session_mask_and_draws_an_svg(self) -> None:
        answer = self.act("gaps")
        self.assertIn("--mask shape.txt", answer.report)
        self.assertTrue(str(answer.result["svg"]).startswith("<?xml"))
        self.assert_rounds_unchanged()

    def test_the_cap_is_the_session_top(self) -> None:
        answer = self.act("gaps", gaps={"top": 1})
        self.assertEqual(
            sum(len(group["cells"]) for group in _listed(answer, "gaps")), 1
        )

    def test_a_missing_round_is_refused(self) -> None:
        answer = self.act("gaps", number=9)
        self.assertEqual((answer.exit, answer.result), (2, {}))
        self.assertIn("rounds/009/grid_source.json", answer.report)
        self.assert_rounds_unchanged()

    def test_a_mask_with_problems_is_refused(self) -> None:
        self.session["mask"] = ["XX", "X"]
        answer = self.act("gaps")
        self.assertEqual(answer.exit, 2)
        self.assertTrue(answer.report.startswith("the mask has problems\n"))


class TestShade(ReadCase):
    """`shade` answers the cells of each word it found."""

    def test_one_word_gives_the_cells_of_its_paste_form(self) -> None:
        answer = self.act("shade", shade={"word": "rose"})
        self.assertEqual(answer.exit, 0)
        paste = _PASTE_FORM.search(answer.report)
        assert paste is not None
        self.assertEqual(
            answer.result["found"],
            [{"word": "ROSE", "cells": json.loads(paste.group(1))}],
        )
        self.assertTrue(str(answer.result["svg"]).startswith("<?xml"))
        self.assert_rounds_unchanged()

    def test_a_word_list_gives_the_listed_candidates(self) -> None:
        (self.folder / "words.txt").write_text(
            "ROSE\nZEBRA\n", encoding="utf-8", newline="\n"
        )
        answer = self.act("shade", shade={"words": "words.txt", "min_length": 4})
        self.assertEqual(answer.exit, 0)
        self.assertEqual(
            [found["word"] for found in _listed(answer, "found")], ["ROSE"]
        )
        self.assertIsNone(answer.result["svg"])

    def test_a_list_this_grid_cannot_spell_is_exit_one(self) -> None:
        (self.folder / "words.txt").write_text(
            "ZEBRA\n", encoding="utf-8", newline="\n"
        )
        answer = self.act("shade", shade={"words": "words.txt"})
        self.assertEqual((answer.exit, answer.result["found"]), (1, []))

    def test_no_word_and_no_list_is_refused(self) -> None:
        answer = self.act("shade")
        self.assertEqual((answer.exit, answer.result), (2, {}))
        self.assertIn("give exactly one of --words", answer.report)
        self.assert_rounds_unchanged()


class TestPreview(ReadCase):
    """`preview` draws the round again, at the session's cell size."""

    def test_a_new_cell_size_redraws_it(self) -> None:
        default = self.act("preview")
        smaller = self.act("preview", preview={"cell": 24})
        self.assertEqual((default.exit, smaller.exit, smaller.report), (0, 0, ""))
        self.assertNotEqual(
            _view_box(default.result["svg"]), _view_box(smaller.result["svg"])
        )
        self.assert_rounds_unchanged()

    def test_features_are_drawn(self) -> None:
        plain = self.act("preview")
        featured = self.act("preview", preview={"features": ["PROMISE"]})
        self.assertEqual(featured.exit, 0)
        self.assertNotEqual(plain.result["svg"], featured.result["svg"])

    def test_a_stray_is_warned(self) -> None:
        grid = cwa_session.round_dir(self.folder, 1) / "grid_source.json"
        document = json.loads(grid.read_text(encoding="utf-8"))
        document["rows"][3] = document["rows"][3][:9] + "Q" + document["rows"][3][10:]
        grid.write_text(json.dumps(document), encoding="utf-8", newline="\n")
        answer = self.act("preview")
        self.assertEqual(answer.exit, 0)
        self.assertIn("cell 3,9 (Q) belongs to no entry", answer.warnings[0])

    def test_a_linked_round_is_refused_before_anything_runs(self) -> None:
        link = cwa_session.round_dir(self.folder, 2)
        link.symlink_to(cwa_session.round_dir(self.folder, 1), target_is_directory=True)
        for action in ("preview", "gaps", "shade"):
            with (
                self.subTest(action=action),
                self.assertRaisesRegex(cwa_errors.RequestError, "is a link"),
            ):
                self.act(action, number=2)

    def test_a_cell_too_large_is_refused(self) -> None:
        answer = self.act("preview", preview={"cell": 100000})
        self.assertEqual((answer.exit, answer.result), (2, {}))
        self.assert_rounds_unchanged()


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
