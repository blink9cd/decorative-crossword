"""Grouped suite: `cw_app.py` run as a child process under a temporary HOME.

The boundary a Dock app actually crosses: a fresh interpreter, named options,
one request file, one JSON object on stdout. HOME points at an empty temporary
folder, so nothing the run does can reach the real one.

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

sys.path.insert(0, str(Path(__file__).resolve().parent))

import cwa_fixtures as fx  # noqa: E402 - bootstraps every import below

#: Seconds a child run may take before the case fails rather than hangs.
_TIMEOUT = 60


class TestChildProcess(fx.FolderCase):
    """Each case runs the real entry point in its own interpreter."""

    def _run(self, action: str, body: object) -> subprocess.CompletedProcess[str]:
        """Run `action` on `body` (JSON-encoded into a request file)."""
        request = self.root / "request.json"
        request.write_text(json.dumps(body), encoding="utf-8", newline="\n")
        home = self.root / "home"
        home.mkdir(exist_ok=True)
        # reliability: ignore[RL005] leaf: cw_app.py answers in-process and spawns nothing
        return subprocess.run(
            [
                sys.executable,
                str(fx.SCRIPT),
                "--action",
                action,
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

    def test_opening_the_sample_session(self) -> None:
        folder = self.sample_project()
        run = self._run("open-project", {"folder": str(folder)})
        self.assertEqual((run.returncode, run.stderr), (0, ""))
        reply = json.loads(run.stdout)
        self.assertEqual(reply["result"]["session"], fx.sample_session_payload())
        self.assertEqual(
            sorted(reply), ["action", "exit", "report", "result", "schema", "warnings"]
        )

    def test_the_sample_command_line(self) -> None:
        folder = self.sample_project()
        body = {"folder": str(folder), "session": fx.sample_session_payload()}
        reply = json.loads(self._run("command-line", body).stdout)
        self.assertEqual(reply["result"]["argv"][0], "fill")
        self.assertIn("--feature PROMISE@1,5,down", reply["result"]["text"])

    def test_a_bad_request_is_exit_two_and_one_stderr_line(self) -> None:
        run = self._run("open-project", {"folder": "relative"})
        self.assertEqual((run.returncode, run.stdout), (2, ""))
        self.assertEqual(len(run.stderr.splitlines()), 1)

    def test_the_shipped_samples_are_what_the_backend_prints(self) -> None:
        for name in ("good", "bad"):
            with self.subTest(sample=name):
                request = fx.TOOL / "samples" / f"check-mask-{name}.request.json"
                body = json.loads(request.read_text(encoding="utf-8"))
                reply = fx.TOOL / "samples" / f"check-mask-{name}.reply.json"
                self.assertEqual(
                    self._run("check-mask", body).stdout,
                    reply.read_text(encoding="utf-8"),
                )

    def test_nothing_is_written_to_home(self) -> None:
        folder = self.sample_project()
        self._run(
            "save-session",
            {"folder": str(folder), "session": fx.sample_session_payload()},
        )
        self.assertEqual(list((self.root / "home").iterdir()), [])


if __name__ == "__main__":  # pragma: no cover - direct-invocation entry point
    unittest.main()
