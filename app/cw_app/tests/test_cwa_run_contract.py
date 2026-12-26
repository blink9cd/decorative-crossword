"""Grouped suite: the run actions' replies hold the shape the app's reply fixtures fix.

The fixtures in `app/samples/replies/` are the contract between this backend and
the page: every key, at every depth, with the type it holds. Each case builds a
real reply and compares its shape with the fixture's, so a renamed or retyped
field fails here before the page meets it. The run actions' request fields and
a black-box run of the entry point are checked here too.

Entry point assumptions: run by the parent aggregator's `load_tests` hook; the
fixtures import puts every module on `sys.path`, so the file also runs alone.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import unittest
from pathlib import Path
from typing import Any
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cwa_fixtures as fx  # noqa: E402 - bootstraps every import below

import cwa_argv  # noqa: E402 - on sys.path once the fixtures are imported
import cwa_cli_run  # noqa: E402 - same bootstrap
import cwa_request  # noqa: E402 - same bootstrap
import cwa_session  # noqa: E402 - same bootstrap

#: Seconds a child run may take before the case fails rather than hangs.
_TIMEOUT = 60


def _shape(value: Any) -> Any:
    """`value`'s shape: each key's shape for an object, the first item's for a list.

    An empty list has no item to compare, so its shape is the bare marker `[]`,
    which matches any list.
    """
    if isinstance(value, dict):
        return {key: _shape(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_shape(value[0])] if value else []
    return type(value).__name__


def _same_shape(fixture: Any, actual: Any) -> bool:
    """Whether `actual` holds every key `fixture` holds, and no other, typed alike."""
    if isinstance(fixture, dict):
        return (
            isinstance(actual, dict)
            and sorted(fixture) == sorted(actual)
            and all(_same_shape(fixture[key], actual[key]) for key in fixture)
        )
    if isinstance(fixture, list):
        return isinstance(actual, list) and (
            not fixture or not actual or _same_shape(fixture[0], actual[0])
        )
    return fixture == actual


class ContractCase(fx.FolderCase):
    """A copy of the heart sample and the envelope of any request on it."""

    def setUp(self) -> None:
        """Copy the sample project."""
        super().setUp()
        self.folder = self.sample_project()

    def reply(
        self, action: str, session: dict[str, object] | None = None, **fields: object
    ) -> dict[str, Any]:
        """The envelope `action` answers on the folder."""
        request = fx.run_request(
            action, self.folder, session or fx.fast_session(), **fields
        )
        return fx.envelope_of(request)

    def assert_fixture_shape(self, name: str, reply: dict[str, Any]) -> None:
        """`reply` has the shape of the fixture `name`, at every depth."""
        fixture = fx.reply_fixture(name)
        self.assertTrue(
            _same_shape(_shape(fixture), _shape(reply)),
            f"{name}: {_shape(fixture)} != {_shape(reply)}",
        )


class TestFixtureShapes(ContractCase):
    """Each run reply has its fixture's shape."""

    def test_a_conforming_fill(self) -> None:
        reply = self.reply("fill")
        self.assertEqual(reply["exit"], 0)
        self.assert_fixture_shape("fill-exit0", reply)

    def test_a_near_miss_with_a_stray(self) -> None:
        self.reply("fill")
        grid = cwa_session.round_dir(self.folder, 1) / "grid_source.json"
        document = json.loads(grid.read_text(encoding="utf-8"))
        document["rows"][3] = document["rows"][3][:9] + "Q" + document["rows"][3][10:]
        grid.write_text(json.dumps(document), encoding="utf-8", newline="\n")
        reply = self.reply("fill", source_round=1)
        self.assertEqual(reply["exit"], 1)
        self.assert_fixture_shape("fill-exit1", reply)

    def test_gaps(self) -> None:
        self.reply("fill")
        self.assert_fixture_shape("gaps", self.reply("gaps", round=1))

    def test_shade_one_word(self) -> None:
        self.reply("fill")
        session = fx.fast_session()
        shade = session["shade"]
        assert isinstance(shade, dict)
        shade["word"] = "ROSE"
        self.assert_fixture_shape("shade-word", self.reply("shade", session, round=1))

    def test_a_refusal(self) -> None:
        session = fx.fast_session()
        session["pins"] = [{"answer": "PROMISE", "row": 0, "col": 0, "dir": "across"}]
        reply = self.reply("fill", session)
        self.assertEqual(reply["exit"], 2)
        self.assert_fixture_shape("refusal", reply)

    def test_preview(self) -> None:
        self.reply("fill")
        reply = self.reply("preview", round=1)
        self.assertEqual(
            sorted(reply["result"]),
            ["report_path", "report_truncated", "svg", "svg_path"],
        )


class TestRunRequests(unittest.TestCase):
    """The run actions' request fields."""

    def _parse(self, action: str, **fields: object) -> cwa_request.Request:
        """`fields` (with a folder and a session) parsed for `action`."""
        body = {
            "folder": str(Path("/a").absolute()),
            "session": {"schema": 1},
            **fields,
        }
        return cwa_request.parse_request(action, json.dumps(body).encode("utf-8"))

    def test_fill_takes_an_optional_source_round(self) -> None:
        self.assertIsNone(self._parse("fill").source_round)
        self.assertEqual(self._parse("fill", source_round=2).source_round, 2)

    def test_a_read_needs_its_round(self) -> None:
        for action in ("gaps", "shade", "preview"):
            with self.subTest(action=action):
                self.assertEqual(self._parse(action, round=3).round_number, 3)
                with self.assertRaisesRegex(cwa_request.RequestError, "round"):
                    self._parse(action)

    def test_a_round_is_a_number_from_one(self) -> None:
        for value in (0, -1, None, True, "1", 1.5):
            with (
                self.subTest(value=value),
                self.assertRaisesRegex(cwa_request.RequestError, "round"),
            ):
                self._parse("gaps", round=value)


class TestCapture(fx.FolderCase):
    """A command run in-process, its streams captured as a terminal would show them."""

    def test_a_line_the_parser_refuses_is_its_exit_and_message(self) -> None:
        captured = cwa_cli_run.run_captured(self.root, ["fill"], lambda args: 0)
        self.assertEqual((captured.exit, captured.stdout), (2, ""))
        self.assertIn("the following arguments are required", captured.stderr)

    def test_an_exit_with_a_message_is_exit_one(self) -> None:
        def stop(args: object) -> int:
            raise SystemExit("stopped")

        argv = ["preview", "--source", "a.json", "--out", "b.svg"]
        self.assertEqual(cwa_cli_run.run_captured(self.root, argv, stop).exit, 1)

    def test_it_runs_in_the_folder(self) -> None:
        def where(args: object) -> int:
            print(Path.cwd())
            return 0

        argv = ["preview", "--source", "a.json", "--out", "b.svg"]
        captured = cwa_cli_run.run_captured(self.root, argv, where)
        self.assertEqual(Path(captured.stdout.strip()).resolve(), self.root)
        self.assertNotEqual(Path.cwd().resolve(), self.root)

    def test_the_entry_point_is_imported_from_its_file(self) -> None:
        with mock.patch.dict(sys.modules):
            sys.modules.pop("decorative_crossword", None)
            module = cwa_cli_run.cli_module()
            self.assertIs(cwa_cli_run.cli_module(), module)
        self.assertEqual(Path(str(module.__file__)), cwa_argv.cli_script())

    def test_warnings_are_split_from_what_a_refusal_said(self) -> None:
        tool = cwa_cli_run.tool_name()
        stderr = f"{tool}: warning: cell 0,0 (Q)\n{tool}: refused\n"
        self.assertEqual(
            cwa_cli_run.split_warnings(stderr),
            ((f"{tool}: warning: cell 0,0 (Q)",), f"{tool}: refused\n"),
        )


class TestChildProcess(ContractCase):
    """`cw_app.py fill` run as a child under a temporary HOME."""

    def test_a_fill_answers_its_round(self) -> None:
        request = self.root / "request.json"
        body = {"folder": str(self.folder), "session": fx.fast_session()}
        request.write_text(json.dumps(body), encoding="utf-8", newline="\n")
        home = self.root / "home"
        home.mkdir()
        # reliability: ignore[RL005] leaf: cw_app.py answers in-process and spawns nothing
        child = subprocess.run(
            [
                sys.executable,
                str(fx.SCRIPT),
                "--action",
                "fill",
                "--request",
                str(request),
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            env={**os.environ, "HOME": str(home)},
            cwd=self.root,
            timeout=_TIMEOUT,
            check=False,
        )
        self.assertEqual((child.returncode, child.stderr), (0, ""))
        reply = json.loads(child.stdout)
        self.assertEqual((reply["exit"], reply["result"]["round"]), (0, 1))
        self.assertEqual(cwa_session.round_numbers(self.folder), [1])
        self.assertEqual(list(home.iterdir()), [])


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
