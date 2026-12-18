"""Shared fixtures for cw_app's grouped suites.

Importing this module is the bootstrap every suite relies on: it puts the tool
folder on `sys.path` and imports the entry point, which adds the backend's own
`src/` and the crossword's `src/`, so the suites import `cwa_*` and `cw_*`
modules by bare name.

Named `*_fixtures.py` rather than `test_*.py` so discovery skips it.
"""

from __future__ import annotations

import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any

TOOL = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(TOOL))

import cw_app  # noqa: E402 - import follows the sys.path bootstrap above
import cwa_dispatch  # noqa: E402 - on sys.path once the entry point is imported
import cwa_request  # noqa: E402 - same bootstrap

#: The entry point, for the black-box runs.
SCRIPT = TOOL / "cw_app.py"

#: The crossword project this tool sits in.
PROJECT = cw_app.PROJECT

#: The app's sample project folder: a session for the heart sample.
SAMPLE_FOLDER = PROJECT / "app" / "samples"

#: The sample's own session file.
SAMPLE_SESSION = SAMPLE_FOLDER / "session.json"

#: The heart sample's bank, which the sample session names relative to its folder.
HEART_BANK = PROJECT / "samples" / "heart_mask" / "bank.json"


#: Fill settings under which the heart sample conforms at its first node: every
#: density and theme floor wide open, one pin, no look-ahead, a step cap. A run
#: takes a fraction of a second and is the same every time.
FAST_FILL: dict[str, object] = {
    "seed": 5,
    "min_blocked": 0.0,
    "max_blocked": 100.0,
    "min_themes": 0,
    "min_entries_per_theme": 1,
    "time_budget": 0.0,
    "max_steps": 200,
    "look_ahead": 0,
}

#: The heart sample's own pin, PROMISE down the middle.
PROMISE_PIN: dict[str, object] = {
    "answer": "PROMISE",
    "row": 1,
    "col": 5,
    "dir": "down",
}

#: The cells PROMISE takes there.
PROMISE_CELLS = [[row, 5] for row in range(1, 8)]

#: The folder holding the Dock app's reply fixtures, the contract for results.
REPLIES = PROJECT / "app" / "samples" / "replies"


def fast_session(**fill: object) -> dict[str, object]:
    """The sample session with only PROMISE pinned and `FAST_FILL`, plus `fill`."""
    payload = sample_session_payload()
    payload["pins"] = [PROMISE_PIN]
    settings = payload["fill"]
    assert isinstance(settings, dict)
    settings.update(FAST_FILL, **fill)
    return payload


def run_request(
    action: str, folder: Path, session: dict[str, object], **fields: object
) -> cwa_request.Request:
    """A request for a run action, through the real parser."""
    body = {"folder": str(folder), "session": session, **fields}
    return cwa_request.parse_request(action, json.dumps(body).encode("utf-8"))


def envelope_of(request: cwa_request.Request) -> dict[str, Any]:
    """The envelope the dispatcher prints for `request`, parsed."""
    parsed: dict[str, Any] = json.loads(cwa_dispatch.answer(request))
    return parsed


def reply_fixture(name: str) -> dict[str, Any]:
    """The `reply` object of one of the app's reply fixtures."""
    parsed: dict[str, Any] = json.loads(
        (REPLIES / f"{name}.json").read_text(encoding="utf-8")
    )
    reply: dict[str, Any] = parsed["reply"]
    return reply


def sample_session_payload() -> dict[str, object]:
    """The app's sample session, parsed, as a fresh dict a test may edit."""
    payload: dict[str, object] = json.loads(SAMPLE_SESSION.read_text(encoding="utf-8"))
    return payload


class FolderCase(unittest.TestCase):
    """A case with a fresh, resolved temporary directory as `self.root`."""

    def setUp(self) -> None:
        """Make the directory, removed again when the case ends."""
        self.root = Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(shutil.rmtree, self.root)

    def project(self, name: str = "project") -> Path:
        """A new empty project folder under the case's directory."""
        folder = self.root / name
        folder.mkdir()
        return folder

    def sample_project(self) -> Path:
        """A copy of the sample session in a folder whose bank path resolves.

        The sample names its bank relative to its own folder, so the copy sits
        two levels under a `samples/heart_mask/bank.json` of its own.
        """
        bank = self.root / "samples" / "heart_mask" / "bank.json"
        bank.parent.mkdir(parents=True)
        shutil.copyfile(HEART_BANK, bank)
        folder = self.root / "app" / "samples"
        folder.mkdir(parents=True)
        shutil.copyfile(SAMPLE_SESSION, folder / "session.json")
        return folder
