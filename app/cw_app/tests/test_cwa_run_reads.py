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
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cwa_fixtures as fx  # noqa: E402 - bootstraps every import below

import cw_read_commands  # noqa: E402 - on sys.path once the fixtures are imported
import cw_shade  # noqa: E402 - same bootstrap
import cwa_cli_run  # noqa: E402 - same bootstrap
import cwa_envelope  # noqa: E402 - same bootstrap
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
        self.assertIn(str(Path("rounds/009/grid_source.json")), answer.report)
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

    def test_shade_runs_search_and_place_word_only_once(self) -> None:
        (self.folder / "words.txt").write_text(
            "ROSE\nZEBRA\n", encoding="utf-8", newline="\n"
        )
        with mock.patch.object(
            cw_shade, "search_hidden_words", wraps=cw_shade.search_hidden_words
        ) as spy_search:
            list_answer = self.act(
                "shade", shade={"words": "words.txt", "min_length": 4}
            )
        self.assertEqual(list_answer.exit, 0)
        self.assertEqual(spy_search.call_count, 1)

        with mock.patch.object(
            cw_shade, "place_word", wraps=cw_shade.place_word
        ) as spy_place:
            word_answer = self.act("shade", shade={"word": "rose"})
        self.assertEqual(word_answer.exit, 0)
        self.assertEqual(spy_place.call_count, 1)

    def test_shade_bounds_oversize_found_list_and_report(self) -> None:
        (self.folder / "words.txt").write_text("ROSE\n", encoding="utf-8", newline="\n")
        with (
            mock.patch.object(cwa_envelope, "REPORT_BUDGET", 120),
            mock.patch.object(cwa_envelope, "FOUND_BUDGET", 10),
        ):
            answer = self.act("shade", shade={"words": "words.txt", "min_length": 4})
        self.assertEqual(answer.exit, 0)
        self.assertLessEqual(
            len(answer.render("shade")) + 1, cwa_envelope.MAX_REPLY_BYTES
        )
        self.assertEqual(answer.result["found"], [])
        self.assertTrue(any("truncated" in w for w in answer.warnings))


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

    def test_preview_bounds_oversize_report_and_warnings(self) -> None:
        huge_out = "x" * 600
        many_warnings = "\n".join(f"warning line {i}" for i in range(60)) + "\n"
        captured = cwa_cli_run.Captured(exit=0, stdout=huge_out, stderr=many_warnings)
        with (
            mock.patch.object(cwa_cli_run, "run_captured", return_value=captured),
            mock.patch.object(cwa_envelope, "REPORT_BUDGET", 200),
            mock.patch.object(cwa_envelope, "WARNINGS_BUDGET", 220),
        ):
            answer = self.act("preview")
        self.assertEqual(answer.exit, 0)
        self.assertLessEqual(cwa_envelope.encoded_size(answer.report), 200)
        self.assertLess(len(answer.warnings), 60)
        self.assertTrue(
            any("warnings" in w and "truncated" in w for w in answer.warnings)
        )
        self.assertTrue(
            any("report" in w and "truncated" in w for w in answer.warnings)
        )

    def test_preview_omits_oversized_svg_with_warning(self) -> None:
        with mock.patch.object(cwa_envelope, "SVG_BUDGET", 32):
            answer = self.act("preview")
        self.assertEqual(answer.exit, 0)
        self.assertIsNone(answer.result["svg"])
        self.assertIs(answer.result.get("svg_omitted"), True)
        self.assertTrue(any("SVG" in w and "omitted" in w for w in answer.warnings))

    def test_word_list_shade_with_warning_does_not_mark_svg_omitted(self) -> None:
        words = self.folder / "words.txt"
        words.write_text("PROMISE\n", encoding="utf-8", newline="\n")
        grid = cwa_session.round_dir(self.folder, 1) / "grid_source.json"
        document = json.loads(grid.read_text(encoding="utf-8"))
        document["rows"][3] = document["rows"][3][:9] + "Q" + document["rows"][3][10:]
        grid.write_text(json.dumps(document), encoding="utf-8", newline="\n")
        answer = self.act("shade", shade={"words": "words.txt"})
        self.assertEqual(answer.exit, 0)
        self.assertIsNone(answer.result["svg"])
        self.assertNotIn("svg_omitted", answer.result)
        self.assertTrue(answer.warnings)

    def test_gaps_shade_and_preview_omit_svg_when_envelope_exceeds_reply_limit(
        self,
    ) -> None:
        cases: tuple[tuple[str, dict[str, dict[str, object]]], ...] = (
            ("preview", {}),
            ("gaps", {}),
            ("shade", {"shade": {"word": "PROMISE"}}),
        )
        for action, extra in cases:
            full = self.act(action, 1, **extra)
            self.assertIsNotNone(full.result["svg"])
            full_len = len(full.render(action))
            no_svg_answer = cwa_envelope.Answer(
                exit=full.exit,
                report=full.report,
                result={**full.result, "svg": None, "svg_omitted": True},
                warnings=(*full.warnings, cwa_envelope.SVG_OMITTED_WARNING),
            )
            tight_limit = len(no_svg_answer.render(action)) + 64
            self.assertLess(tight_limit, full_len)
            with (
                self.subTest(action=action),
                mock.patch.object(cwa_envelope, "MAX_REPLY_BYTES", tight_limit),
            ):
                fitted = self.act(action, 1, **extra)
                self.assertEqual(fitted.exit, 0)
                self.assertIsNone(fitted.result["svg"])
                self.assertIs(fitted.result.get("svg_omitted"), True)
                self.assertTrue(
                    any("SVG" in w and "omitted" in w for w in fitted.warnings)
                )
                self.assertLessEqual(len(fitted.render(action)) + 1, tight_limit)
            with (
                self.subTest(action=f"{action}-too-small"),
                mock.patch.object(cwa_envelope, "MAX_REPLY_BYTES", 64),
                self.assertRaisesRegex(cwa_errors.RequestError, "reply limit"),
            ):
                self.act(action, 1, **extra)

    def test_refused_read_action_does_not_overwrite_persisted_svg(self) -> None:
        sentinel = "<svg>prior</svg>"
        prior = self.folder / ".reports" / "last-preview.svg"
        prior.parent.mkdir(parents=True, exist_ok=True)
        prior.write_text(sentinel, encoding="utf-8", newline="\n")

        def _refuse_after_writing(args: object) -> int:
            out_path = getattr(args, "out", None)
            if isinstance(out_path, Path):
                out_path.write_text("<svg>bad</svg>", encoding="utf-8", newline="\n")
            return run.EXIT_REFUSED

        with mock.patch.object(
            cw_read_commands, "run_preview", side_effect=_refuse_after_writing
        ):
            answer = self.act("preview", 1)
        self.assertEqual(answer.exit, run.EXIT_REFUSED)
        self.assertEqual(prior.read_text(encoding="utf-8"), sentinel)


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
