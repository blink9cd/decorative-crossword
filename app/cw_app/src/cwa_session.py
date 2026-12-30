"""cwa_session: a project folder's session on disk, its mask as `shape.txt`, and its rounds.

A project folder holds `session.json`, `shape.txt` (the mask, in the CLI's own
format, so the folder stays usable from a terminal), and `rounds/NNN/`. A folder
holding a `shape.txt` but no `session.json` (one made by hand with the CLI) is
adopted: it opens with that mask and every default, and gains a `session.json`
the first time it is saved (a root `grid_source.json` beside it becomes its
first round, in `cwa_adopt`).

Every write goes through the crossword's own atomic writer, after the inside-
the-folder check, so a write is whole or absent and never lands elsewhere.
"""

from __future__ import annotations

import json
import os
from collections.abc import Sequence
from dataclasses import dataclass, replace
from pathlib import Path

import cw_emit
import cw_input
import cw_json
import cw_mask
import cwa_errors
import cwa_paths
import cwa_schema

#: The session file's name in a project folder.
SESSION_FILE = "session.json"

#: The mask file's name, the one the CLI's `--mask` reads.
SHAPE_FILE = "shape.txt"

#: The folder holding one subfolder per round.
ROUNDS_DIR = "rounds"

#: Hidden folder at the project root holding latest read-action reports and SVGs.
REPORT_DIR = ".reports"

#: Digits in a round folder's name: `rounds/001`.
ROUND_DIGITS = 3

#: Spaces per level in `session.json`, so a person can read and diff it.
_INDENT = 2

#: The line prefix the CLI's mask reader treats as a comment.
_COMMENT = "#"


@dataclass(frozen=True)
class MaskProblem:
    """One fault in a mask: its 1-based line, or None for a fault of the whole picture."""

    line: int | None
    reason: str


def _row_problem(line: int, row: str, width: int) -> MaskProblem | None:
    """The first fault of one row, held to `width`, or None.

    Width before characters, as the CLI's reader judges it: a ragged row's fault
    is its width, whatever character it ends near.
    """
    if not row:
        return MaskProblem(line, "the row is blank: every row is one grid row")
    if len(row) != width:
        return MaskProblem(
            line, f"the row is {len(row)} cells wide but the first row is {width}"
        )
    for index, char in enumerate(row):
        if char not in (cw_mask.FREE, cw_mask.MASKED):
            return MaskProblem(
                line,
                f"column {index + 1} holds {char!r}: a row holds only "
                f"{cw_mask.FREE!r} (free) or {cw_mask.MASKED!r} (never a letter)",
            )
    return None


def shape_text(rows: Sequence[str]) -> str:
    """The mask rows as `shape.txt` holds them, one per line."""
    return "".join(f"{row}\n" for row in rows)


def mask_problems(rows: Sequence[str]) -> list[MaskProblem]:
    """Every row at fault, or else any fault of the whole picture; empty when it is good.

    No rows is no mask, which is not a fault. Whole-picture faults (too large,
    every cell masked) are the CLI's own reader's verdict, in its wording. A
    picture past the side cap is that one fault alone, judged here by its row
    count and its widest row, where the CLI measures the first row (it refuses
    a ragged row first): listing each of thousands of faulty rows would grow
    the reply past what the app reads, and the folder could not be opened.
    """
    if not rows:
        return []
    too_big = cw_mask.oversize_reason(
        SHAPE_FILE, len(rows), max(len(row) for row in rows)
    )
    if too_big is not None:
        return [MaskProblem(None, too_big)]
    width = next((len(row) for row in rows if row), 0)
    found = [_row_problem(line, row, width) for line, row in enumerate(rows, start=1)]
    problems = [problem for problem in found if problem is not None]
    if problems:
        return problems
    try:
        cw_mask.parse_mask(shape_text(rows), SHAPE_FILE)
    except cw_mask.MaskError as exc:
        return [MaskProblem(None, str(exc))]
    return []


def _read_text(folder: Path, name: str) -> str:
    """The text of `name` in `folder`, read as the CLI reads an input, or RequestError."""
    path = cwa_paths.inside(folder, Path(name))
    try:
        return cw_input.read_input_text(path)
    except (OSError, UnicodeDecodeError) as exc:
        raise cwa_errors.RequestError(f"could not read {name}: {exc}") from exc


def _stored_session(folder: Path) -> cwa_schema.Session:
    """The session `session.json` holds, or RequestError naming the file.

    The file may have been edited by hand, so every way its content can be
    wrong reaches here as a ValueError (RequestError is one), and is answered.
    """
    text = _read_text(folder, SESSION_FILE)
    try:
        return cwa_schema.parse_session(cw_json.loads(text))
    except ValueError as exc:
        raise cwa_errors.RequestError(f"{SESSION_FILE}: {exc}") from exc


def _adopted_session(folder: Path) -> cwa_schema.Session:
    """A default session holding `shape.txt`'s rows, comments dropped, trailing space trimmed."""
    lines = cw_input.editor_lines(_read_text(folder, SHAPE_FILE))
    rows = tuple(line.rstrip() for line in lines if not line.startswith(_COMMENT))
    return replace(cwa_schema.default_session(), mask=rows)


def is_adopted(folder: Path) -> bool:
    """Whether opening `folder` adopts it: it has no `session.json` yet."""
    return not os.path.lexists(folder / SESSION_FILE)


#: The grid file a CLI-made folder may hold at its root when unmasked.
_ROOT_GRID_FILE = "grid_source.json"


def load_session(folder: Path) -> cwa_schema.Session:
    """The folder's session: `session.json`, or one adopted from `shape.txt` or `grid_source.json`.

    RequestError when the folder holds none of those, or the file is unreadable
    or not a schema 1 session.
    """
    if not is_adopted(folder):
        return _stored_session(folder)
    if os.path.lexists(folder / SHAPE_FILE):
        return _adopted_session(folder)
    if os.path.lexists(folder / _ROOT_GRID_FILE):
        return cwa_schema.default_session()
    raise cwa_errors.RequestError(
        f"{folder} is not a crossword project: it holds none of {SESSION_FILE}, "
        f"{SHAPE_FILE}, or {_ROOT_GRID_FILE}"
    )


def _write(folder: Path, name: str, text: str) -> None:
    """Write `text` to `name` in `folder` atomically, or RequestError."""
    path = cwa_paths.inside(folder, Path(name))
    try:
        cw_emit.write_atomically(path, text)
    except cw_emit.EmitError as exc:
        raise cwa_errors.RequestError(str(exc)) from exc


def session_text(session: cwa_schema.Session) -> str:
    """`session` as `session.json` holds it: indented, in schema order, readable text.

    Not `cw_emit.dumps_document`, which sorts keys for the grid contract; a
    session reads best in the order the schema lists it.
    """
    return (
        json.dumps(
            cwa_schema.session_to_json(session), indent=_INDENT, ensure_ascii=False
        )
        + "\n"
    )


def save_session(
    folder: Path,
    session: cwa_schema.Session,
    *,
    preserve_mask: bool = False,
) -> list[MaskProblem]:
    """Write `session.json`, and write or remove `shape.txt` when the mask is clear.

    The session is always written, so no edit is lost to a bad mask. A mask
    with problems leaves `shape.txt` as it was, and the problems are returned
    for the page to show. An empty mask removes an existing regular `shape.txt`
    so terminal runs see the unmasked state too. When `preserve_mask` is true,
    the existing on-disk mask and `shape.txt` are kept untouched while other
    session edits are saved.
    """
    if preserve_mask:
        session = replace(session, mask=load_session(folder).mask)
    problems = mask_problems(session.mask)
    text = session_text(session)
    if len(text.encode("utf-8")) > cw_input.MAX_INPUT_BYTES:
        source = SHAPE_FILE if preserve_mask and is_adopted(folder) else SESSION_FILE
        raise cwa_errors.RequestError(
            f"{SESSION_FILE} would exceed the {cw_input.MAX_INPUT_BYTES} bytes allowed; "
            f"shrink or fix {source} before saving"
        )
    _write(folder, SESSION_FILE, text)
    if not preserve_mask:
        if session.mask and not problems:
            _write(folder, SHAPE_FILE, shape_text(session.mask))
        elif not session.mask:
            shape = folder / SHAPE_FILE
            if os.path.lexists(shape) and not cwa_paths.is_link(shape):
                cwa_paths.inside(folder, Path(SHAPE_FILE))
                try:
                    shape.unlink()
                except OSError as exc:
                    raise cwa_errors.RequestError(
                        f"could not remove {SHAPE_FILE}: {exc}"
                    ) from exc
    return problems


def round_dir(folder: Path, number: int) -> Path:
    """Round `number`'s folder: `rounds/001` for 1."""
    return folder / ROUNDS_DIR / f"{number:0{ROUND_DIGITS}d}"


def round_source(folder: Path, number: int) -> Path:
    """Round `number`'s folder, to read from; RequestError when it is a link.

    A linked round folder (or a linked `rounds` parent) could point a run's
    reads anywhere on disk, so it is no round (`round_numbers` skips it) and is
    never read. A missing folder is answered as it is, for the CLI to refuse
    naming the file it lacks.
    """
    rounds = folder / ROUNDS_DIR
    if cwa_paths.is_link(rounds):
        raise cwa_errors.RequestError(
            f"{ROUNDS_DIR} is a link, not a folder: a round is "
            "read only from a folder of its own"
        )
    cwa_paths.inside(folder, Path(ROUNDS_DIR))
    path = round_dir(folder, number)
    if cwa_paths.is_link(path):
        raise cwa_errors.RequestError(
            f"{ROUNDS_DIR}/{path.name} is a link, not a round folder: a round is "
            "read only from a folder of its own"
        )
    return path


def round_numbers(folder: Path) -> list[int]:
    """Every round folder's number, in order; a name of any other shape is not a round.

    A link is not a round either, even one to a folder (`round_source`).
    """
    rounds = folder / ROUNDS_DIR
    # Each step can meet a folder it may not read or search: `is_dir` raises
    # for a permission fault rather than answering False, so all are guarded.
    try:
        if cwa_paths.is_link(rounds) or not rounds.is_dir():
            return []
        cwa_paths.inside(folder, Path(ROUNDS_DIR))
        return sorted(
            int(entry.name)
            for entry in rounds.iterdir()
            if entry.is_dir()
            and not cwa_paths.is_link(entry)
            and len(entry.name) == ROUND_DIGITS
            and entry.name.isascii()
            and entry.name.isdigit()
        )
    except OSError as exc:
        raise cwa_errors.RequestError(f"could not list {ROUNDS_DIR}: {exc}") from exc


#: The first number a round's name cannot hold: `rounds/999` is the last round.
ROUND_LIMIT = 10**ROUND_DIGITS


def next_round(folder: Path) -> int:
    """The number the next round takes: one past the highest, or 1.

    A name the number would take that is already taken by anything else (a
    file named `001`, a link) is stepped past, so the round never lands on it.
    """
    number = max(round_numbers(folder), default=0) + 1
    while os.path.lexists(round_dir(folder, number)):
        number += 1
    return number
