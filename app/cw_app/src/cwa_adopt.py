"""cwa_adopt: a folder made with the command line, opened as a project.

A folder holding `shape.txt` but no `session.json` is adopted (`cwa_session`).
When it also holds the crossword's `grid_source.json` at its root and has no
round yet, that grid is imported as the first round through the same
draft-then-publish path a fill takes (`cwa_rounds`), with a `preview.svg` drawn
by the crossword's own `preview` when the grid can be drawn. The root file is
left where it is, and a folder that already has a round imports nothing, so
opening it again never imports the grid twice.

The root file is read only when it resolves inside the folder: a link leading
out of it is not imported, and the folder opens without it. A grid the
crossword's `preview` refuses (exit 2) is not imported either; a drawing that
fails any other way leaves the round without its picture.
"""

from __future__ import annotations

import os
import stat
from dataclasses import dataclass, replace
from pathlib import Path

import cw_input
import cw_read_commands
import cwa_argv
import cwa_cli_run
import cwa_errors
import cwa_paths
import cwa_rounds
import cwa_schema
import cwa_session


#: The crossword's exit for a refused input: its `preview` could not read the grid.
_REFUSED = 2

#: Open flags for reading a root grid without following links or blocking on a FIFO.
_OPEN_FLAGS: int = (
    os.O_RDONLY
    | getattr(os, "O_NOFOLLOW", 0)
    | getattr(os, "O_NONBLOCK", 0)
    | getattr(os, "O_NOCTTY", 0)
    | getattr(os, "O_BINARY", 0)
)


@dataclass(frozen=True)
class Adoption:
    """An adopted folder's session, and what importing its grid added to the reply."""

    session: cwa_schema.Session
    report: str
    warnings: tuple[str, ...]


def adopt(folder: Path, session: cwa_schema.Session) -> Adoption:
    """Import `folder`'s root grid as its first round, if it has one and no round yet.

    The session starts at the folder's last round, so a folder whose rounds
    were made before it was adopted shows the newest one.
    """
    report: str = ""
    warnings: tuple[str, ...] = ()
    # lexists, not exists: a dangling link is answered with a warning too.
    if os.path.lexists(folder / cwa_argv.GRID_FILE):
        report, warnings = _import_root_grid(folder, session)
    last = max(cwa_session.round_numbers(folder), default=0)
    return Adoption(replace(session, current_round=last), report, warnings)


def _import_root_grid(
    folder: Path, session: cwa_schema.Session
) -> tuple[str, tuple[str, ...]]:
    """Publish the root grid as the next round: the report line, and any warning."""
    if cwa_session.round_numbers(folder):
        return "", ()
    try:
        number, undrawn = _publish_grid(folder, session)
    except cwa_errors.RequestError as exc:
        return "", (f"{cwa_argv.GRID_FILE} was not imported: {exc}",)
    report = f"imported {cwa_argv.GRID_FILE} as round {number}\n"
    if undrawn is None:
        return report, ()
    return report, (f"round {number} has no preview: {undrawn}",)


def _read_root_grid(path: Path) -> bytes:
    """Read `path` without following symlinks or blocking, capped at `MAX_INPUT_BYTES`."""
    descriptor = os.open(path, _OPEN_FLAGS)
    with os.fdopen(descriptor, "rb") as stream:
        status = os.fstat(stream.fileno())
        if not stat.S_ISREG(status.st_mode):
            raise cwa_errors.RequestError("could not copy it: it is not a regular file")
        if status.st_size > cw_input.MAX_INPUT_BYTES:
            raise cwa_errors.RequestError(
                "could not copy it: it exceeds the maximum input size"
            )
        data = stream.read(cw_input.MAX_INPUT_BYTES + 1)
    if len(data) > cw_input.MAX_INPUT_BYTES:
        raise cwa_errors.RequestError(
            "could not copy it: it exceeds the maximum input size"
        )
    return data


def _publish_grid(folder: Path, session: cwa_schema.Session) -> tuple[int, str | None]:
    """Copy the root grid into a draft, draw it, and publish it: its round, and why undrawn.

    RequestError when the grid leads out of the folder, cannot be copied, is
    refused by the crossword, or the round cannot be published.
    """
    try:
        cwa_paths.inside(folder, Path(cwa_argv.GRID_FILE))
    except cwa_errors.RequestError as exc:
        # The write-side wording ("the app writes only inside it") would mislead
        # here: this is a read, refused because of where the link leads.
        raise cwa_errors.RequestError("it is a link leading out of the folder") from exc
    number = cwa_session.next_round(folder)
    with cwa_rounds.draft(folder) as draft:
        try:
            data = _read_root_grid(folder / cwa_argv.GRID_FILE)
            (draft / cwa_argv.GRID_FILE).write_bytes(data)
        except OSError as exc:
            raise cwa_errors.RequestError(f"could not copy it: {exc}") from exc
        exit_code, undrawn = _draw(folder, session, draft)
        if exit_code == _REFUSED:
            # A grid the crossword cannot read is no round: the draft goes with it.
            raise cwa_errors.RequestError(str(undrawn))
        cwa_rounds.publish(folder, draft, number)
    return number, undrawn


def _draw(
    folder: Path, session: cwa_schema.Session, draft: Path
) -> tuple[int, str | None]:
    """Draw the draft's grid into its `preview.svg`: the exit, and None or why undrawn."""
    argv = cwa_argv.grid_preview_argv(
        session,
        folder,
        source=draft / cwa_argv.GRID_FILE,
        out=draft / cwa_argv.PREVIEW_FILE,
    )
    captured = cwa_cli_run.run_captured(folder, argv, cw_read_commands.run_preview)
    if captured.exit == 0 and (draft / cwa_argv.PREVIEW_FILE).is_file():
        return 0, None
    _, said = cwa_cli_run.split_warnings(captured.stderr)
    reason = said.strip() or f"the crossword's preview ended with exit {captured.exit}"
    return captured.exit, reason
