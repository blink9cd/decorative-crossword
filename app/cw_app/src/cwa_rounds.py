"""cwa_rounds: a run's files, gathered in a draft and published whole as `rounds/NNN/`.

A run writes into a draft folder inside `rounds/`, under a name no round can
have (`cwa_session.round_numbers` reads only three-digit names), and `publish`
renames the finished draft into place. A rename is atomic, so a round is either
complete or absent: a run the app stops partway (its process group killed)
leaves a draft, never a half-written round. The next draft clears any such
leftover, so they never pile up.

Every path is checked with `cwa_paths.inside` after resolution, so a `rounds`
folder or round name that is a link leading out of the project folder is
refused before anything is written through it.
"""

from __future__ import annotations

import contextlib
import os
import shutil
import uuid
from collections.abc import Iterator
from pathlib import Path

import cw_emit
import cwa_errors
import cwa_paths
import cwa_session

#: The file a round keeps its report in.
REPORT_FILE = "report.txt"

#: The file a round keeps its command line in.
COMMAND_FILE = "command.txt"

#: How a draft's name begins. The leading dot keeps it out of a Finder listing,
#: and no round's three-digit name can begin this way.
DRAFT_PREFIX = ".draft-"


def _rounds_folder(folder: Path) -> Path:
    """The project's `rounds/`, made when missing, and inside the folder."""
    rounds = cwa_paths.inside(folder, Path(cwa_session.ROUNDS_DIR))
    if cwa_paths.is_link(folder / cwa_session.ROUNDS_DIR):
        raise cwa_errors.RequestError(
            f"{cwa_session.ROUNDS_DIR} is a link, not a folder"
        )
    try:
        rounds.mkdir(exist_ok=True)
    except OSError as exc:
        raise cwa_errors.RequestError(
            f"could not make {cwa_session.ROUNDS_DIR}: {exc}"
        ) from exc
    return rounds


def _clear_leftovers(rounds: Path) -> None:
    """Remove every draft folder an earlier run left behind; nothing else.

    Only folders under the draft prefix: those are this module's own, and no
    run is active beside this one, since the app runs one action at a time. A
    link under that name is left alone, never followed: what it leads to is
    not a draft, wherever it is.
    """
    for entry in rounds.iterdir():
        if (
            entry.name.startswith(DRAFT_PREFIX)
            and not cwa_paths.is_link(entry)
            and entry.is_dir()
        ):
            shutil.rmtree(entry)


def _new_draft(rounds: Path) -> Path:
    """Clear leftover drafts and make a new one in `rounds`, or RequestError."""
    path = rounds / f"{DRAFT_PREFIX}{uuid.uuid4().hex}"
    try:
        _clear_leftovers(rounds)
        path.mkdir()
    except OSError as exc:
        raise cwa_errors.RequestError(
            f"could not make a draft in {cwa_session.ROUNDS_DIR}: {exc}"
        ) from exc
    return path


@contextlib.contextmanager
def draft(folder: Path) -> Iterator[Path]:
    """A new, empty draft folder in `rounds/`, removed on leaving unless published."""
    path = _new_draft(_rounds_folder(folder))
    try:
        yield path
    finally:
        if path.exists():
            shutil.rmtree(path)


def write_file(draft_path: Path, name: str, text: str) -> None:
    """Write `text` to `name` in the draft, atomically, or RequestError saying why not."""
    try:
        cw_emit.write_atomically(draft_path / name, text)
    except cw_emit.EmitError as exc:
        raise cwa_errors.RequestError(str(exc)) from exc


def publish(folder: Path, draft_path: Path, number: int) -> Path:
    """Rename the draft to round `number`'s folder, and return that folder.

    RequestError when `rounds/` is a link, or the round's folder already exists,
    or leads out of the project folder: a round is never replaced, and never
    written elsewhere.
    """
    target = cwa_session.round_dir(folder, number)
    cwa_paths.inside(folder, target)
    if cwa_paths.is_link(folder / cwa_session.ROUNDS_DIR):
        raise cwa_errors.RequestError(
            f"{cwa_session.ROUNDS_DIR} is a link, not a folder"
        )
    # lexists, not exists: a dangling link at the name is still a name taken.
    if os.path.lexists(target):
        raise cwa_errors.RequestError(
            f"round {number} already exists at {target}; it is never replaced"
        )
    try:
        draft_path.rename(target)
    except OSError as exc:
        raise cwa_errors.RequestError(
            f"could not publish round {number} at {target}: {exc}"
        ) from exc
    return target
