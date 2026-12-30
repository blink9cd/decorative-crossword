"""Grouped suite: the six core project actions, each called with a parsed request.

Covers `new-project`, `open-project`, `save-session`, `check-mask`,
`bank-answers`, and `command-line`; the 13 re-exported bank, file, and grid
actions are tested in sibling suites beside this file.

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

    def test_paginates_answers_with_offset_limit_and_total_count(self) -> None:
        folder = self.project()
        entries = [
            {"answer": f"WORD{chr(65 + i // 26)}{chr(65 + i % 26)}"} for i in range(30)
        ]
        (folder / "many.json").write_text(
            json.dumps({"themes": {}, "entries": entries}),
            encoding="utf-8",
            newline="\n",
        )
        page1 = actions.bank_answers(
            _request(
                "bank-answers", folder=folder, banks=["many.json"], offset=0, limit=12
            )
        )
        self.assertEqual(page1.exit, 0)
        self.assertEqual(len(_listed(page1, "answers")), 12)
        self.assertEqual(page1.result["offset"], 0)
        self.assertEqual(page1.result["total_answers"], 30)
        self.assertEqual(page1.result["next_offset"], 12)
        self.assertTrue(page1.result["has_more"])

        page3 = actions.bank_answers(
            _request(
                "bank-answers", folder=folder, banks=["many.json"], offset=24, limit=12
            )
        )
        self.assertEqual(len(_listed(page3, "answers")), 6)
        self.assertEqual(page3.result["next_offset"], 30)
        self.assertFalse(page3.result["has_more"])

        with self.assertRaisesRegex(cwa_errors.RequestError, "past the end"):
            actions.bank_answers(
                _request("bank-answers", folder=folder, banks=["many.json"], offset=31)
            )

    def test_large_bank_answers_reply_stays_within_max_reply_bytes(self) -> None:
        folder = self.project()
        # More answers than DEFAULT_BANK_ANSWERS_LIMIT, plus huge themes/written forms.
        themes = {
            f"t{i}": {"label": f"Theme {i}", "summary": "s" * 200} for i in range(500)
        }
        entries = [
            {
                "answer": f"ANS{chr(65 + (i // 676) % 26)}"
                f"{chr(65 + (i // 26) % 26)}{chr(65 + i % 26)}",
                "theme": "t0",
            }
            for i in range(500)
        ]
        (folder / "huge.json").write_text(
            json.dumps({"themes": themes, "entries": entries}),
            encoding="utf-8",
            newline="\n",
        )
        answer = actions.bank_answers(
            _request("bank-answers", folder=folder, banks=["huge.json"])
        )
        self.assertEqual(answer.exit, 0)
        encoded = answer.render("bank-answers")
        self.assertLessEqual(len(encoded) + 1, cwa_envelope.MAX_REPLY_BYTES)
        self.assertEqual(answer.result["total_answers"], 500)
        self.assertTrue(answer.result["has_more"])

        # Tight themes and reply budgets force both theme capping and page halving.
        with (
            mock.patch.object(actions, "_THEMES_BUDGET", 400),
            mock.patch.object(cwa_envelope, "MAX_REPLY_BYTES", 2000),
        ):
            tight = actions.bank_answers(
                _request("bank-answers", folder=folder, banks=["huge.json"], limit=200)
            )
        self.assertEqual(tight.exit, 0)
        self.assertLessEqual(len(tight.render("bank-answers")) + 1, 2000)
        self.assertLess(len(_listed(tight, "answers")), 200)
        tight_themes = tight.result["themes"]
        assert isinstance(tight_themes, dict)
        self.assertLess(len(tight_themes), 500)
        self.assertTrue(any("themes" in w and "truncated" in w for w in tight.warnings))
        self.assertEqual(answer.warnings, ())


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

    def test_open_project_omits_oversized_adopted_mask_while_keeping_mask_errors(
        self,
    ) -> None:
        folder = self.project()
        (folder / "shape.txt").write_text(
            ("." * 400 + "\n") * 3000, encoding="utf-8", newline="\n"
        )
        answer = actions.open_project(_request("open-project", folder=folder))
        self.assertEqual(answer.exit, 0)
        encoded = answer.render("open-project")
        self.assertLessEqual(len(encoded) + 1, cwa_envelope.MAX_REPLY_BYTES)
        session_out = answer.result["session"]
        assert isinstance(session_out, dict)
        self.assertEqual(session_out["mask"], [])
        self.assertTrue(answer.result["mask_errors"])
        self.assertTrue(any("mask" in w and "omitted" in w for w in answer.warnings))

    def test_open_project_keeps_mask_omitted_warning_when_adoption_warnings_hit_cap(
        self,
    ) -> None:
        folder = self.project()
        (folder / "shape.txt").write_text(
            ("." * 400 + "\n") * 3000, encoding="utf-8", newline="\n"
        )
        filled_warnings = tuple(
            f"adopt warning {i}: " + ("w" * 1024) for i in range(80)
        )
        real_adopt = actions.cwa_adopt.adopt

        def noisy_adopt(
            project: Path, session: cwa_schema.Session
        ) -> actions.cwa_adopt.Adoption:
            adopted = real_adopt(project, session)
            return actions.cwa_adopt.Adoption(
                session=adopted.session,
                report=adopted.report,
                warnings=filled_warnings,
            )

        with mock.patch.object(actions.cwa_adopt, "adopt", side_effect=noisy_adopt):
            answer = actions.open_project(_request("open-project", folder=folder))
        self.assertEqual(answer.exit, 0)
        self.assertTrue(any("mask" in w and "omitted" in w for w in answer.warnings))

    def test_bank_answers_validates_project_folder(self) -> None:
        missing = self.root / "no-such-project"
        with self.assertRaisesRegex(cwa_errors.RequestError, "no folder"):
            actions.bank_answers(
                _request("bank-answers", folder=missing, banks=["b.json"])
            )

    def test_open_project_omitted_mask_preserved_across_unrelated_save(self) -> None:
        folder = self.project()
        shape = folder / "shape.txt"
        shape.write_text(("." * 400 + "\n") * 3000, encoding="utf-8", newline="\n")
        opened = actions.open_project(_request("open-project", folder=folder))
        self.assertEqual(opened.exit, 0)
        self.assertTrue(opened.result["mask_omitted"])
        session_out = opened.result["session"]
        assert isinstance(session_out, dict)
        self.assertEqual(session_out["mask"], [])
        self.assertTrue(opened.result["mask_errors"])

        edited = json.loads(json.dumps(session_out))
        edited["banks"] = ["b.json"]
        saved = actions.save_session(
            _request(
                "save-session",
                folder=folder,
                session=edited,
                preserve_mask=True,
            )
        )
        self.assertEqual(saved.exit, 0)
        self.assertTrue(shape.is_file())
        self.assertTrue(saved.result["mask_errors"])
        stored = json.loads((folder / "session.json").read_text(encoding="utf-8"))
        self.assertEqual(len(stored["mask"]), 3000)
        self.assertEqual(stored["banks"], ["b.json"])

    def test_command_line_refuses_when_round_limit_reached(self) -> None:
        folder = self.sample_project()
        (folder / "rounds" / "999").mkdir(parents=True)
        payload = fx.sample_session_payload()
        with self.assertRaisesRegex(cwa_errors.RequestError, "already holds"):
            actions.command_line(
                _request("command-line", folder=folder, session=payload, mode="fill")
            )
        with self.assertRaisesRegex(cwa_errors.RequestError, "already holds"):
            actions.command_line(
                _request(
                    "command-line",
                    folder=folder,
                    session=payload,
                    mode="fill-again",
                    source_round=999,
                )
            )


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
