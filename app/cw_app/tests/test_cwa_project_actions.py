"""Grouped suite: the six non-bank-editing project actions, each called with a parsed request.

Entry point assumptions: run by the parent aggregator's `load_tests` hook; the
fixtures import puts every module on `sys.path`, so the file also runs alone.
"""

from __future__ import annotations

import json
import shlex
import sys
import unittest
from pathlib import Path
from typing import Any
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cwa_fixtures as fx  # noqa: E402 - bootstraps every import below

import cwa_argv  # noqa: E402 - on sys.path once the fixtures are imported
import cwa_envelope  # noqa: E402 - same bootstrap
import cwa_errors  # noqa: E402 - same bootstrap
import cwa_project_actions as actions  # noqa: E402 - same bootstrap
import cwa_request  # noqa: E402 - same bootstrap
import cwa_schema  # noqa: E402 - same bootstrap


def _request(action: str, **fields: object) -> cwa_request.Request:
    """A request for `action`, through the real parser, so every case is a real one."""
    body = {
        key: str(value) if isinstance(value, Path) else value
        for key, value in fields.items()
    }
    return cwa_request.parse_request(action, json.dumps(body).encode("utf-8"))


def _listed(answer: cwa_envelope.Answer, key: str) -> list[Any]:
    """The list `answer.result[key]` holds, checked to be one."""
    value = answer.result[key]
    assert isinstance(value, list)
    return value


class TestNewProject(fx.FolderCase):
    """new-project makes the skeleton in a new or empty folder, and nowhere else."""

    def test_a_new_folder_gets_the_skeleton(self) -> None:
        folder = self.root / "My Crossword"
        answer = actions.new_project(_request("new-project", folder=folder))
        self.assertEqual(answer.exit, 0)
        self.assertTrue((folder / "rounds").is_dir())
        saved = json.loads((folder / "session.json").read_text(encoding="utf-8"))
        self.assertEqual(saved, answer.result["session"])
        self.assertEqual(
            saved, cwa_schema.session_to_json(cwa_schema.default_session())
        )

    def test_an_empty_folder_is_used(self) -> None:
        folder = self.project()
        self.assertEqual(
            actions.new_project(_request("new-project", folder=folder)).exit, 0
        )

    def test_a_folder_holding_only_finder_metadata_is_used(self) -> None:
        # Finder writes .DS_Store into a folder merely opened in it.
        folder = self.project()
        (folder / ".DS_Store").write_bytes(b"")
        answer = actions.new_project(_request("new-project", folder=folder))
        self.assertEqual(answer.exit, 0, answer.report)
        self.assertTrue((folder / "session.json").is_file())

    def test_a_folder_holding_files_is_refused(self) -> None:
        folder = self.project()
        (folder / "notes.txt").write_text("", encoding="utf-8", newline="\n")
        answer = actions.new_project(_request("new-project", folder=folder))
        self.assertEqual(answer.exit, 2)
        self.assertIn("not empty", answer.report)
        self.assertFalse((folder / "session.json").exists())

    def test_a_file_in_the_way_is_refused(self) -> None:
        path = self.root / "taken"
        path.write_text("", encoding="utf-8", newline="\n")
        answer = actions.new_project(_request("new-project", folder=path))
        self.assertEqual(answer.exit, 2)
        self.assertIn("not a folder", answer.report)

    def test_an_unlistable_folder_is_refused(self) -> None:
        folder = self.project()
        with mock.patch.object(Path, "iterdir", side_effect=PermissionError("denied")):
            answer = actions.new_project(_request("new-project", folder=folder))
        self.assertEqual(answer.exit, 2)
        self.assertIn("denied", answer.report)

    def test_a_missing_parent_is_refused(self) -> None:
        folder = self.root / "missing" / "child"
        answer = actions.new_project(_request("new-project", folder=folder))
        self.assertEqual(answer.exit, 2)
        self.assertIn("could not create", answer.report)


class TestOpenProject(fx.FolderCase):
    """open-project answers the session, its rounds, and whether it was adopted."""

    def test_the_sample_opens(self) -> None:
        folder = self.sample_project()
        (folder / "rounds" / "001").mkdir(parents=True)
        answer = actions.open_project(_request("open-project", folder=folder))
        self.assertEqual(answer.exit, 0)
        self.assertEqual(answer.result["session"], fx.sample_session_payload())
        self.assertEqual(answer.result["rounds"], [1])
        self.assertFalse(answer.result["adopted"])
        self.assertEqual(answer.result["mask_errors"], [])

    def test_an_oversize_mask_opens_with_its_problem_listed(self) -> None:
        # The folder still opens, so the operator can cut the mask to size.
        folder = self.project()
        (folder / "shape.txt").write_text("...\n" * 26, encoding="utf-8", newline="\n")
        answer = actions.open_project(_request("open-project", folder=folder))
        self.assertEqual(answer.exit, 0)
        problems = _listed(answer, "mask_errors")
        self.assertEqual(len(problems), 1)
        self.assertIsNone(problems[0]["line"])
        self.assertIn("26x3", problems[0]["reason"])

    def test_thousands_of_faulty_rows_are_one_size_problem(self) -> None:
        # One problem per row would grow the reply past the app's 1 MiB cap, and
        # the folder could not be opened to fix the mask.
        folder = self.project()
        rows = ["...", "....", "a"] * 1000
        session = cwa_schema.session_to_json(cwa_schema.default_session())
        session["mask"] = rows
        (folder / "session.json").write_text(
            json.dumps(session), encoding="utf-8", newline="\n"
        )
        answer = actions.open_project(_request("open-project", folder=folder))
        self.assertEqual(answer.exit, 0)
        problems = _listed(answer, "mask_errors")
        self.assertEqual(len(problems), 1)
        self.assertIsNone(problems[0]["line"])
        self.assertIn("3000x4", problems[0]["reason"])
        self.assertLess(len(json.dumps(answer.result["mask_errors"])), 1024)
        self.assertLess(len(json.dumps(answer.result)), 64 * 1024)

    def test_a_row_past_the_side_cap_is_one_size_problem(self) -> None:
        folder = self.project()
        session = cwa_schema.session_to_json(cwa_schema.default_session())
        session["mask"] = ["..", "." * 26, "x"]
        (folder / "session.json").write_text(
            json.dumps(session), encoding="utf-8", newline="\n"
        )
        answer = actions.open_project(_request("open-project", folder=folder))
        problems = _listed(answer, "mask_errors")
        self.assertEqual(len(problems), 1)
        self.assertIn("3x26", problems[0]["reason"])

    def test_a_shape_only_folder_is_adopted(self) -> None:
        folder = self.project()
        (folder / "shape.txt").write_text("X.\n..\n", encoding="utf-8", newline="\n")
        answer = actions.open_project(_request("open-project", folder=folder))
        self.assertTrue(answer.result["adopted"])
        self.assertIn("adopted", answer.report)

    def test_a_missing_folder_is_a_request_error(self) -> None:
        with self.assertRaisesRegex(cwa_errors.RequestError, "no folder"):
            actions.open_project(_request("open-project", folder=self.root / "gone"))


class TestSaveSession(fx.FolderCase):
    """save-session saves, and lists the mask's problems."""

    def test_a_good_session_saves_cleanly(self) -> None:
        folder = self.project()
        answer = actions.save_session(
            _request("save-session", folder=folder, session=fx.sample_session_payload())
        )
        self.assertEqual((answer.exit, answer.result["mask_errors"]), (0, []))
        self.assertTrue((folder / "shape.txt").is_file())

    def test_a_bad_mask_still_saves_and_says_why_shape_was_not(self) -> None:
        folder = self.project()
        body = {"schema": 1, "mask": ["X.", "Q."]}
        answer = actions.save_session(
            _request("save-session", folder=folder, session=body)
        )
        self.assertEqual(answer.exit, 0)
        self.assertEqual(_listed(answer, "mask_errors")[0]["line"], 2)
        self.assertIn("shape.txt not written", answer.report)
        self.assertTrue((folder / "session.json").is_file())


class TestCheckMask(unittest.TestCase):
    """check-mask is exit 0 for a good mask and exit 2 listing each problem."""

    def test_a_good_mask(self) -> None:
        answer = actions.check_mask(_request("check-mask", mask=["X.", ".."]))
        self.assertEqual((answer.exit, answer.result), (0, {"mask_errors": []}))

    def test_a_bad_mask(self) -> None:
        answer = actions.check_mask(_request("check-mask", mask=["XX", "XX"]))
        self.assertEqual(answer.exit, 2)
        (problem,) = _listed(answer, "mask_errors")
        self.assertIsNone(problem["line"])
        self.assertIn(problem["reason"], answer.report)


class TestBankAnswers(fx.FolderCase):
    """bank-answers lists every answer and theme, or the bank's refusal."""

    def test_the_heart_bank(self) -> None:
        folder = self.sample_project()
        answer = actions.bank_answers(
            _request(
                "bank-answers",
                folder=folder,
                banks=["../../samples/heart_mask/bank.json"],
            )
        )
        self.assertEqual(answer.exit, 0)
        answers = answer.result["answers"]
        assert isinstance(answers, list)
        self.assertIn("PROMISE", [entry["answer"] for entry in answers])
        themes = answer.result["themes"]
        assert isinstance(themes, dict)
        self.assertTrue(all({"label", "summary"} <= set(t) for t in themes.values()))
        self.assertEqual(answer.result["bank_errors"], [])

    def test_a_missing_bank_is_reported_not_raised(self) -> None:
        folder = self.project()
        answer = actions.bank_answers(
            _request("bank-answers", folder=folder, banks=["no.json"])
        )
        self.assertEqual(answer.exit, 2)
        (error,) = _listed(answer, "bank_errors")
        self.assertIn("no.json", error)
        self.assertEqual(answer.result["answers"], [])


class TestCommandLine(fx.FolderCase):
    """command-line answers the next round's fill argv, and a line a terminal runs."""

    def test_the_text_is_the_argv_behind_the_running_interpreter(self) -> None:
        folder = self.sample_project()
        (folder / "rounds" / "001").mkdir(parents=True)
        payload = fx.sample_session_payload()
        answer = actions.command_line(
            _request("command-line", folder=folder, session=payload, source_round=1)
        )
        expected = cwa_argv.fill_argv(
            cwa_schema.parse_session(payload),
            folder,
            source_round=1,
            out=folder / "rounds" / "002" / "grid_source.json",
            preview=folder / "rounds" / "002" / "preview.svg",
        )
        self.assertEqual(answer.result["argv"], expected)
        self.assertEqual(
            answer.result["text"],
            "mkdir -p rounds/002 && "
            + shlex.join([sys.executable, str(cwa_argv.cli_script()), *expected]),
        )
        self.assertNotIn(str(folder), " ".join(expected))

    def test_a_mask_with_problems_is_refused(self) -> None:
        folder = self.project()
        body = {"schema": 1, "banks": ["b.json"], "mask": ["X.", "Q."]}
        answer = actions.command_line(
            _request("command-line", folder=folder, session=body)
        )
        self.assertEqual((answer.exit, answer.result), (2, {}))
        self.assertIn("mask line 2", answer.report)


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
