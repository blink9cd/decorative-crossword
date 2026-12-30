"""Grouped suite: the `fill` action, run in-process on a copy of the heart sample.

Each case runs the crossword's real `fill` under `fx.FAST_FILL`, so a run takes a
fraction of a second and gives the same grid every time.

Entry point assumptions: run by the parent aggregator's `load_tests` hook; the
fixtures import puts every module on `sys.path`, so the file also runs alone.
"""

from __future__ import annotations

import json
import os
import shlex
import subprocess
import sys
import unittest
from pathlib import Path
from typing import Any
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cwa_fixtures as fx  # noqa: E402 - bootstraps every import below

import cw_commands  # noqa: E402 - on sys.path once the fixtures are imported
import cwa_envelope  # noqa: E402 - same bootstrap
import cwa_errors  # noqa: E402 - same bootstrap
import cwa_project_actions  # noqa: E402 - same bootstrap
import cwa_rounds  # noqa: E402 - same bootstrap
import cwa_run_actions as run  # noqa: E402 - same bootstrap
import cwa_session  # noqa: E402 - same bootstrap

#: The four files a round holds.
_ROUND_FILES = ["command.txt", "grid_source.json", "preview.svg", "report.txt"]

#: Seconds the terminal run of a round's command may take before the case fails.
_TIMEOUT = 60

#: The stray letter the source cases plant, and where.
_STRAY_ROW, _STRAY_COL, _STRAY = 3, 9, "Q"


def _listed(answer: cwa_envelope.Answer, key: str) -> list[Any]:
    """The list `answer.result[key]` holds, checked to be one."""
    value = answer.result[key]
    assert isinstance(value, list)
    return value


class FillCase(fx.FolderCase):
    """A copy of the heart sample, and a way to fill it."""

    def setUp(self) -> None:
        """Copy the sample project."""
        super().setUp()
        self.folder = self.sample_project()

    def fill(
        self, session: dict[str, object] | None = None, **fields: object
    ) -> cwa_envelope.Answer:
        """Run `fill` on the folder with `session` (the fast one by default)."""
        request = fx.run_request(
            "fill", self.folder, session or fx.fast_session(), **fields
        )
        return run.fill(request)

    def round_files(self, number: int) -> list[str]:
        """The names in round `number`'s folder."""
        return sorted(
            p.name for p in cwa_session.round_dir(self.folder, number).iterdir()
        )

    def rounds_entries(self) -> list[str]:
        """Every name in `rounds/`, round or not."""
        return sorted(p.name for p in (self.folder / "rounds").iterdir())

    def plant_stray(self, number: int) -> None:
        """Put a lone Q into round `number`'s grid, as a hand edit would."""
        grid = cwa_session.round_dir(self.folder, number) / "grid_source.json"
        document = json.loads(grid.read_text(encoding="utf-8"))
        row = document["rows"][_STRAY_ROW]
        document["rows"][_STRAY_ROW] = row[:_STRAY_COL] + _STRAY + row[_STRAY_COL + 1 :]
        grid.write_text(json.dumps(document), encoding="utf-8", newline="\n")


class TestConformingFill(FillCase):
    """A conforming fill writes round 1 and answers its structured result."""

    def test_round_one_holds_the_four_files(self) -> None:
        answer = self.fill()
        self.assertEqual(answer.exit, 0)
        self.assertEqual(answer.result["round"], 1)
        self.assertEqual(self.round_files(1), _ROUND_FILES)
        self.assertEqual(self.rounds_entries(), ["001"])

    def test_the_result_is_read_from_the_round(self) -> None:
        answer = self.fill()
        round_dir = cwa_session.round_dir(self.folder, 1)
        grid = json.loads((round_dir / "grid_source.json").read_text(encoding="utf-8"))
        self.assertEqual(_listed(answer, "rows"), grid["rows"])
        self.assertEqual(
            answer.result["svg"],
            (round_dir / "preview.svg").read_text(encoding="utf-8"),
        )
        self.assertEqual(
            answer.report, (round_dir / "report.txt").read_text(encoding="utf-8")
        )
        self.assertEqual(
            (
                answer.result["conforming"],
                answer.result["missed"],
                answer.result["strays"],
            ),
            (True, [], []),
        )

    def test_the_pin_is_featured_with_its_cells(self) -> None:
        self.assertEqual(
            self.fill().result["featured"],
            [{"answer": "PROMISE", "cells": fx.PROMISE_CELLS}],
        )

    def test_the_report_is_the_terminal_run_of_its_command(self) -> None:
        answer = self.fill()
        command = cwa_session.round_dir(self.folder, 1) / "command.txt"
        argv = shlex.split(command.read_text(encoding="utf-8"))
        # reliability: ignore[RL005] leaf: the crossword's CLI runs in-process and spawns nothing
        terminal = subprocess.run(
            argv,
            capture_output=True,
            text=True,
            encoding="utf-8",
            cwd=self.folder,
            env={**os.environ, "HOME": str(self.root)},
            timeout=_TIMEOUT,
            check=False,
        )
        self.assertEqual(terminal.returncode, 0)
        self.assertEqual(terminal.stdout, answer.report)

    def test_command_txt_is_the_command_line_text_after_its_mkdir(self) -> None:
        session = fx.fast_session()
        line = cwa_project_actions.command_line(
            fx.run_request("command-line", self.folder, session)
        )
        self.fill(session)
        command = cwa_session.round_dir(self.folder, 1) / "command.txt"
        self.assertEqual(
            f"mkdir -p rounds/001 && {command.read_text(encoding='utf-8')}",
            f"{line.result['text']}\n",
        )

    def test_the_copied_text_runs_in_a_fresh_project(self) -> None:
        # The regression: the copied line named a round folder that did not
        # exist yet, so the CLI refused it with exit 2.
        session = fx.fast_session()
        cwa_project_actions.save_session(
            fx.run_request("save-session", self.folder, session)
        )
        line = cwa_project_actions.command_line(
            fx.run_request("command-line", self.folder, session)
        )
        text = str(line.result["text"])
        if sys.platform == "win32":
            # Windows bash on PATH may be WSL (which cannot execute Windows paths and
            # can hold cwd handles open during cleanup), so run the two && steps directly.
            mkdir_part, fill_part = text.split(" && ", 1)
            mkdir_argv = shlex.split(mkdir_part)
            self.assertEqual(mkdir_argv[:2], ["mkdir", "-p"])
            (self.folder / mkdir_argv[2]).mkdir(parents=True, exist_ok=True)
            cmd: list[str] = shlex.split(fill_part)
        else:
            cmd = ["bash", "-c", text]
        # reliability: ignore[RL005] leaf: the crossword's CLI runs in-process and spawns nothing
        terminal = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            cwd=self.folder,
            env={**os.environ, "HOME": str(self.root)},
            timeout=_TIMEOUT,
            check=False,
        )
        self.assertIn(terminal.returncode, (0, 1), terminal.stderr)
        self.assertTrue((self.folder / "rounds" / "001" / "grid_source.json").is_file())

    def test_a_name_taken_by_a_file_is_stepped_past(self) -> None:
        rounds = self.folder / "rounds"
        rounds.mkdir()
        (rounds / "001").write_text("not a round", encoding="utf-8", newline="\n")
        answer = self.fill()
        self.assertEqual(answer.result["round"], 2)
        command = cwa_session.round_dir(self.folder, 2) / "command.txt"
        self.assertIn(
            "rounds/002/grid_source.json", command.read_text(encoding="utf-8")
        )

    def test_a_folder_past_the_last_round_number_is_refused(self) -> None:
        before = (self.folder / "session.json").read_bytes()
        (self.folder / "rounds" / "999").mkdir(parents=True)
        with self.assertRaisesRegex(cwa_errors.RequestError, "999"):
            self.fill()
        self.assertEqual(self.rounds_entries(), ["999"])
        # Refused before the save: the session on disk is the one it started with.
        self.assertEqual((self.folder / "session.json").read_bytes(), before)

    def test_a_second_fill_is_round_two(self) -> None:
        self.fill()
        self.assertEqual(self.fill().result["round"], 2)
        self.assertEqual(self.rounds_entries(), ["001", "002"])

    def test_the_session_it_ran_is_saved(self) -> None:
        session = fx.fast_session()
        self.fill(session)
        saved = json.loads((self.folder / "session.json").read_text(encoding="utf-8"))
        self.assertEqual(saved, session)
        mask = session["mask"]
        assert isinstance(mask, list)
        self.assertEqual(
            (self.folder / "shape.txt").read_text(encoding="utf-8"),
            cwa_session.shape_text(mask),
        )

    def test_oversize_fill_report_is_truncated_in_reply_but_full_on_disk(self) -> None:
        with mock.patch.object(cwa_envelope, "REPORT_BUDGET", 200):
            answer = self.fill()
        self.assertEqual(answer.exit, 0)
        self.assertLessEqual(
            len(answer.render("fill")) + 1, cwa_envelope.MAX_REPLY_BYTES
        )
        self.assertTrue(any("truncated" in w for w in answer.warnings))
        on_disk = (cwa_session.round_dir(self.folder, 1) / "report.txt").read_text(
            encoding="utf-8"
        )
        self.assertGreater(len(on_disk), 200)


class TestNearMiss(FillCase):
    """A fill that cannot conform still writes its round, and says what it missed."""

    def test_an_impossible_pin_is_exit_one_with_its_miss(self) -> None:
        session = fx.fast_session()
        session["pins"] = [
            fx.PROMISE_PIN,
            {"answer": "ROSE", "row": 1, "col": 6, "dir": "down"},
            {"answer": "VOW", "row": None, "col": None, "dir": None},
        ]
        answer = self.fill(session)
        self.assertEqual((answer.exit, answer.result["conforming"]), (1, False))
        # Refused before the search, the grid is the empty start: nothing featured.
        self.assertEqual(answer.result["featured"], [])
        missed = _listed(answer, "missed")
        self.assertEqual(len(missed), 1)
        self.assertIn("pinned features already break", missed[0]["reason"])
        self.assertEqual(missed[0]["cells"], [])
        self.assertEqual(self.round_files(1), _ROUND_FILES)

    def test_a_source_round_is_passed_as_source(self) -> None:
        self.fill()
        answer = self.fill(source_round=1)
        command = cwa_session.round_dir(self.folder, 2) / "command.txt"
        self.assertIn(
            "--source rounds/001/grid_source.json", command.read_text(encoding="utf-8")
        )
        self.assertEqual(answer.exit, 0)

    def test_a_stray_is_warned_and_located(self) -> None:
        self.fill()
        self.plant_stray(1)
        answer = self.fill(source_round=1)
        self.assertEqual(answer.exit, 1)
        self.assertEqual(len(answer.warnings), 1)
        self.assertIn("cell 3,9 (Q) belongs to no entry", answer.warnings[0])
        self.assertEqual(answer.result["strays"], [[_STRAY_ROW, _STRAY_COL]])
        self.assertIn(
            {
                "reason": "the fixed letter Q at (3, 9) belongs to no entry",
                "cells": [[_STRAY_ROW, _STRAY_COL]],
            },
            _listed(answer, "missed"),
        )

    def test_remedy_reread_failure_still_publishes_round_with_warning(self) -> None:
        session = fx.fast_session()
        session["pins"] = [
            fx.PROMISE_PIN,
            {"answer": "ROSE", "row": 1, "col": 6, "dir": "down"},
            {"answer": "VOW", "row": None, "col": None, "dir": None},
        ]
        real_load_banks = run.cw_bank_merge.load_banks
        calls = 0

        def vanish_on_reread(paths: Any) -> Any:
            nonlocal calls
            calls += 1
            if calls >= 2:
                raise OSError("bank vanished")
            return real_load_banks(paths)

        with mock.patch.object(
            run.cw_bank_merge, "load_banks", side_effect=vanish_on_reread
        ):
            answer = self.fill(session)
        self.assertEqual(answer.exit, 1)
        self.assertEqual(answer.result["round"], 1)
        self.assertEqual(answer.result["remedies"], [])
        self.assertEqual(self.round_files(1), _ROUND_FILES)
        self.assertTrue(any("bank vanished" in w for w in answer.warnings))

    def test_remedies_validate_grown_source_grid_for_edge_partial_run(self) -> None:
        source = self.folder / "edge_partial.json"
        source.write_text(
            json.dumps(
                {
                    "rows": [
                        "PROMI.",
                        "......",
                        "......",
                        "......",
                        "......",
                        "......",
                    ]
                }
            ),
            encoding="utf-8",
            newline="\n",
        )
        session = fx.fast_session(rows=9, cols=9, max_blocked=5.0)
        session["mask"] = []
        session["pins"] = []
        answer = self.fill(session, source_path=source.name)
        self.assertEqual((answer.exit, answer.result["conforming"]), (1, False))
        self.assertTrue(_listed(answer, "remedies"))
        self.assertFalse(
            any("could not build remedy suggestions" in w for w in answer.warnings),
            answer.warnings,
        )


class TestRefusals(FillCase):
    """A refused fill answers exit 2 and leaves no round behind."""

    def assert_no_round(self) -> None:
        """Nothing in `rounds/` at all: no round, no draft."""
        self.assertEqual(self.rounds_entries(), [])

    def setUp(self) -> None:
        """An empty `rounds/`, so a stray entry shows."""
        super().setUp()
        (self.folder / "rounds").mkdir()

    def test_a_pin_the_mask_forbids_is_refused(self) -> None:
        session = fx.fast_session()
        session["pins"] = [{"answer": "PROMISE", "row": 0, "col": 0, "dir": "across"}]
        answer = self.fill(session)
        self.assertEqual((answer.exit, answer.result), (2, {}))
        self.assertTrue(answer.report.startswith("decorative_crossword: --feature"))
        self.assertTrue(answer.report.endswith("forbids a letter\n"))
        self.assert_no_round()

    def test_a_mask_with_problems_is_refused_before_running(self) -> None:
        before = (self.folder / "session.json").read_bytes()
        session = fx.fast_session()
        session["mask"] = ["XX", "X"]
        answer = self.fill(session)
        self.assertEqual((answer.exit, answer.result), (2, {}))
        self.assertTrue(answer.report.startswith("the mask has problems\n"))
        self.assertEqual((self.folder / "session.json").read_bytes(), before)
        self.assert_no_round()

    def test_a_command_line_the_parser_refuses(self) -> None:
        session = fx.fast_session()
        session["banks"] = []
        answer = self.fill(session)
        self.assertEqual(answer.exit, 2)
        self.assertIn("--bank", answer.report)
        self.assert_no_round()

    def test_a_missing_source_round_is_refused(self) -> None:
        answer = self.fill(source_round=4)
        self.assertEqual(answer.exit, 2)
        self.assertIn(str(Path("rounds/004/grid_source.json")), answer.report)
        self.assert_no_round()

    def test_a_run_stopped_midway_leaves_no_round(self) -> None:
        with (
            mock.patch.object(cw_commands, "run_fill", side_effect=KeyboardInterrupt),
            self.assertRaises(KeyboardInterrupt),
        ):
            self.fill()
        self.assert_no_round()

    def test_a_draft_a_killed_run_left_is_cleared(self) -> None:
        stale = self.folder / "rounds" / f"{cwa_rounds.DRAFT_PREFIX}killed"
        stale.mkdir()
        (stale / "grid_source.json").write_text("{", encoding="utf-8", newline="\n")
        self.assertEqual(self.fill().exit, 0)
        self.assertEqual(self.rounds_entries(), ["001"])

    def test_oversized_svg_is_omitted_with_warning_and_oversize_reply_publishes_no_round(
        self,
    ) -> None:
        with mock.patch.object(cwa_envelope, "SVG_BUDGET", 32):
            answer = self.fill()
        self.assertEqual(answer.exit, 0)
        self.assertIsNone(answer.result["svg"])
        self.assertTrue(any("SVG" in w and "omitted" in w for w in answer.warnings))
        self.assertEqual(self.rounds_entries(), ["001"])

        # Even without SVG, a reply still exceeding MAX_REPLY_BYTES refuses before publishing.
        with (
            mock.patch.object(cwa_envelope, "MAX_REPLY_BYTES", 64),
            self.assertRaisesRegex(cwa_errors.RequestError, "reply limit"),
        ):
            self.fill()
        with (
            mock.patch.object(cwa_envelope, "SVG_BUDGET", 32),
            mock.patch.object(cwa_envelope, "MAX_REPLY_BYTES", 64),
            self.assertRaisesRegex(cwa_errors.RequestError, "reply limit"),
        ):
            self.fill()
        self.assertEqual(self.rounds_entries(), ["001"])

    def test_command_line_fill_again_refuses_without_source(self) -> None:
        session = fx.fast_session()
        answer = cwa_project_actions.command_line(
            fx.run_request("command-line", self.folder, session, mode="fill-again")
        )
        self.assertEqual(answer.exit, 2)
        self.assertIn("source_round or source_path", answer.report)


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
