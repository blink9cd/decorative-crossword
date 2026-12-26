"""Grouped suite: the action registry, the handler table, and the reply envelope.

Entry point assumptions: run by the parent aggregator's `load_tests` hook; the
fixtures import puts every module on `sys.path`, so the file also runs alone.
"""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cwa_fixtures as fx  # noqa: E402 - bootstraps every import below

import cwa_dispatch  # noqa: E402 - on sys.path once the fixtures are imported
import cwa_envelope  # noqa: E402 - same bootstrap
import cwa_errors  # noqa: E402 - same bootstrap
import cwa_request  # noqa: E402 - same bootstrap


class TestRegistry(unittest.TestCase):
    """Twenty-three actions are named, and each has its handler."""

    def test_the_action_names(self) -> None:
        self.assertEqual(
            cwa_dispatch.ACTION_NAMES,
            (
                "new-project",
                "open-project",
                "save-session",
                "check-mask",
                "bank-answers",
                "read-bank",
                "save-bank",
                "copy-bank",
                "repair-bank",
                "import-words",
                "read-report",
                "read-list",
                "save-list",
                "read-mask",
                "read-grid",
                "save-grid",
                "delete-round",
                "reset-session",
                "command-line",
                "fill",
                "gaps",
                "shade",
                "preview",
            ),
        )

    def test_every_handler_is_a_named_action_with_a_request_shape(self) -> None:
        self.assertLessEqual(set(cwa_dispatch.HANDLERS), set(cwa_dispatch.ACTION_NAMES))
        self.assertLessEqual(
            set(cwa_dispatch.HANDLERS), set(cwa_request.REQUEST_FIELDS)
        )

    def test_every_named_action_has_a_handler(self) -> None:
        self.assertEqual(
            sorted(cwa_dispatch.HANDLERS), sorted(cwa_dispatch.ACTION_NAMES)
        )

    def test_an_action_without_a_handler_is_refused(self) -> None:
        with self.assertRaisesRegex(cwa_errors.RequestError, "no handler"):
            cwa_dispatch.handler_for("bogus")

    def test_a_handled_action_has_its_handler(self) -> None:
        self.assertIs(
            cwa_dispatch.handler_for("check-mask"), cwa_dispatch.HANDLERS["check-mask"]
        )


class TestAnswering(fx.FolderCase):
    """`answer` turns a handler's result, or its refusal, into one envelope."""

    def test_a_handled_request_is_its_envelope(self) -> None:
        request = cwa_request.parse_request("check-mask", b'{"mask": ["X."]}')
        reply = json.loads(cwa_dispatch.answer(request))
        self.assertEqual((reply["action"], reply["exit"]), ("check-mask", 0))

    def test_a_refusal_while_handling_is_exit_two_in_the_envelope(self) -> None:
        body = json.dumps({"folder": str(self.root / "gone")}).encode()
        request = cwa_request.parse_request("open-project", body)
        reply = json.loads(cwa_dispatch.answer(request))
        self.assertEqual(reply["exit"], 2)
        self.assertIn("no folder", reply["report"])
        self.assertEqual(reply["result"], {})


class TestHandEditedSession(fx.FolderCase):
    """A session.json of a wrong shape is answered exit 2, never a traceback."""

    def test_open_project_on_a_list_symmetry(self) -> None:
        folder = self.project()
        text = '{"schema": 1, "fill": {"prefer_symmetry": []}}'
        (folder / "session.json").write_text(text, encoding="utf-8", newline="\n")
        body = json.dumps({"folder": str(folder)}).encode()
        reply = json.loads(
            cwa_dispatch.answer(cwa_request.parse_request("open-project", body))
        )
        self.assertEqual(reply["exit"], 2)
        self.assertIn("prefer_symmetry", reply["report"])


class TestEnvelope(unittest.TestCase):
    """One JSON object with exactly the six envelope keys."""

    def test_the_envelope_shape(self) -> None:
        text = cwa_envelope.envelope("fill", 1, "report\n", ["stray"], {"round": 3})
        self.assertEqual(
            json.loads(text),
            {
                "schema": 1,
                "action": "fill",
                "exit": 1,
                "report": "report\n",
                "warnings": ["stray"],
                "result": {"round": 3},
            },
        )

    def test_the_envelope_is_one_ascii_line(self) -> None:
        text = cwa_envelope.envelope("fill", 0, "é\nü", [], {})
        self.assertTrue(text.isascii())
        self.assertNotIn("\n", text)

    def test_an_answer_renders_through_the_envelope(self) -> None:
        answer = cwa_envelope.Answer(exit=0, report="ok\n", result={"a": 1})
        self.assertEqual(
            answer.render("check-mask"),
            cwa_envelope.envelope("check-mask", 0, "ok\n", (), {"a": 1}),
        )

    def test_envelope_raises_reply_too_large_when_over_limit(self) -> None:
        with self.assertRaises(cwa_envelope.ReplyTooLargeError):
            cwa_envelope.envelope(
                "open-project", 0, "x" * cwa_envelope.MAX_REPLY_BYTES, (), {}
            )

    def test_bounded_helpers_cut_oversize_text_and_lists(self) -> None:
        report, warnings = cwa_envelope.bounded_report(
            "x" * (cwa_envelope.REPORT_BUDGET + 500)
        )
        self.assertLessEqual(
            cwa_envelope.encoded_size(report), cwa_envelope.REPORT_BUDGET
        )
        self.assertEqual(len(warnings), 1)
        reason = cwa_envelope.bounded_reason("y" * (cwa_envelope.REASON_BUDGET + 500))
        self.assertLessEqual(
            cwa_envelope.encoded_size(reason + "\n"), cwa_envelope.REASON_BUDGET
        )
        kept, found_warnings = cwa_envelope.bounded_found(
            [{"word": "ALPHA", "cells": [[0, 0]]} for _ in range(100)],
            budget=200,
        )
        self.assertLess(len(kept), 100)
        self.assertEqual(len(found_warnings), 1)


class TestOversizeDispatch(fx.FolderCase):
    """`cwa_dispatch.answer` never emits a reply exceeding `MAX_REPLY_BYTES`."""

    def test_oversize_open_project_becomes_bounded_exit_two_refusal(self) -> None:
        folder = self.project()
        session = {
            "schema": 1,
            "banks": [f"b{i}.json" for i in range(100_000)],
        }
        (folder / "session.json").write_text(
            json.dumps(session), encoding="utf-8", newline="\n"
        )
        request = cwa_request.parse_request(
            "open-project", json.dumps({"folder": str(folder)}).encode("utf-8")
        )
        raw = cwa_dispatch.answer(request)
        self.assertLessEqual(len(raw) + 1, cwa_envelope.MAX_REPLY_BYTES)
        reply = json.loads(raw)
        self.assertEqual((reply["exit"], reply["result"]), (2, {}))
        self.assertIn("reply limit", reply["report"])

    def test_huge_request_error_is_bounded(self) -> None:
        folder = self.root / ("x" * (cwa_envelope.REASON_BUDGET + 100))
        request = cwa_request.parse_request(
            "open-project", json.dumps({"folder": str(folder)}).encode("utf-8")
        )
        raw = cwa_dispatch.answer(request)
        self.assertLessEqual(len(raw) + 1, cwa_envelope.MAX_REPLY_BYTES)
        reply = json.loads(raw)
        self.assertEqual(reply["exit"], 2)


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
