"""cwa_grid_actions: round grid editor, round deletion, and malformed session reset.

Handles `read-grid`, `save-grid`, `delete-round`, and `reset-session`.
Editing a round's `grid_source.json` always publishes a new round so existing
round history remains immutable.
"""

from __future__ import annotations

import hashlib
import os
import shutil
from dataclasses import replace
from pathlib import Path

import cw_emit
import cw_grid
import cw_grid_document
import cw_input
import cw_island
import cw_json
import cw_read_commands
import cwa_argv
import cwa_bank_actions
import cwa_bank_extras
import cwa_cli_run
import cwa_envelope
import cwa_errors
import cwa_file_actions
import cwa_paths
import cwa_request
import cwa_rounds
import cwa_schema
import cwa_session

Answer = cwa_envelope.Answer

_EXIT_OK = cwa_bank_actions.EXIT_OK
_EXIT_REFUSED = cwa_bank_actions.EXIT_REFUSED

#: Maximum backup attempts when preserving a malformed `session.json`.
_MAX_BACKUP_SUFFIX = 999


def _read_round_grid(folder: Path, number: int) -> tuple[Path, dict[str, object], str]:
    """Read `rounds/NNN/grid_source.json` safely; returns `(path, payload, sha256)`."""
    round_dir = cwa_session.round_source(folder, number)
    grid_path = cwa_paths.inside(folder, round_dir / cwa_argv.GRID_FILE)
    if not os.path.lexists(grid_path):
        raise cwa_errors.RequestError(f"round {number} has no {cwa_argv.GRID_FILE}")
    try:
        raw, st_size = cwa_paths.read_verified_bytes(
            grid_path, cw_input.MAX_INPUT_BYTES
        )
    except OSError as exc:
        raise cwa_errors.RequestError(
            f"could not read round {number} grid: {exc}"
        ) from exc
    if st_size > cw_input.MAX_INPUT_BYTES or len(raw) > cw_input.MAX_INPUT_BYTES:
        raise cwa_errors.RequestError(
            f"round {number} grid exceeds the {cw_input.MAX_INPUT_BYTES} byte limit"
        )
    try:
        payload = cw_json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise cwa_errors.RequestError(
            f"round {number} grid is not valid UTF-8 JSON: {exc}"
        ) from exc
    if not isinstance(payload, dict):
        raise cwa_errors.RequestError(f"round {number} grid must be a JSON object")
    return grid_path, payload, hashlib.sha256(raw).hexdigest()


def _strays_list(rows: tuple[str, ...]) -> list[list[object]]:
    """Stray letters in `rows` as `[row, col, letter]` entries."""
    return [[row, col, letter] for row, col, letter, _ in cw_island.stray_letters(rows)]


def read_grid(request: cwa_request.Request) -> Answer:
    """Read a round's `grid_source.json` rows, stray letters, and SHA-256 digest."""
    folder = cwa_paths.project_folder(
        cwa_bank_actions.required(request.folder, "folder")
    )
    number = cwa_bank_actions.required(request.round_number, "round")
    _, payload, digest = _read_round_grid(folder, number)
    try:
        document = cw_grid_document.parse_document(payload)
    except cw_emit.EmitError as exc:
        return Answer(exit=_EXIT_REFUSED, report=f"{exc}\n", result={})
    return Answer(
        exit=_EXIT_OK,
        report=f"read round {number} grid\n",
        result={
            "round": number,
            "rows": list(document.rows),
            "strays": _strays_list(document.rows),
            "sha256": digest,
        },
    )


def _validate_edited_rows(rows: tuple[str, ...]) -> list[str] | str:
    """Validate edited grid rows; returns normalized list or error message."""
    if not rows:
        return "grid rows must not be empty"
    try:
        validated = cw_grid.validate_rows(list(rows))
    except ValueError as exc:
        return f"invalid grid rows: {exc}"
    return list(validated)


def save_grid(request: cwa_request.Request) -> Answer:
    """Save edited rows from an existing round as a new round with rendered preview."""
    folder = cwa_paths.project_folder(
        cwa_bank_actions.required(request.folder, "folder")
    )
    number = cwa_bank_actions.required(request.round_number, "round")
    rows = cwa_bank_actions.required(request.rows, "rows")
    next_num = cwa_session.next_round(folder)
    if next_num >= cwa_session.ROUND_LIMIT:
        raise cwa_errors.RequestError(
            f"the folder already holds round {cwa_session.ROUND_LIMIT - 1}"
        )
    _, payload, digest = _read_round_grid(folder, number)
    if request.expected_sha256 is not None and request.expected_sha256 != digest:
        return Answer(
            exit=_EXIT_REFUSED,
            report=f"round {number} changed on disk; reopen the editor and retry\n",
            result={},
        )
    checked = _validate_edited_rows(rows)
    if isinstance(checked, str):
        return Answer(exit=_EXIT_REFUSED, report=f"{checked}\n", result={})
    updated = dict(payload)
    updated["rows"] = checked
    try:
        document = cw_grid_document.parse_document(updated)
    except cw_emit.EmitError as exc:
        return Answer(exit=_EXIT_REFUSED, report=f"{exc}\n", result={})
    serialized = cw_emit.dumps_document(updated)
    report_text = f"Edited source grid from round {number} into round {next_num}.\n"
    strays = _strays_list(document.rows)
    if strays:
        report_text += f"Remaining stray letter(s): {len(strays)}.\n"
    session = (
        cwa_schema.default_session()
        if cwa_session.is_adopted(folder)
        else cwa_session.load_session(folder)
    )
    with cwa_rounds.draft(folder) as draft:
        cwa_rounds.write_file(draft, cwa_argv.GRID_FILE, serialized)
        cwa_rounds.write_file(draft, cwa_rounds.REPORT_FILE, report_text)
        cwa_rounds.write_file(
            draft,
            cwa_rounds.COMMAND_FILE,
            f"# edited from round {number}\n",
        )
        preview_argv = cwa_argv.grid_preview_argv(
            session,
            folder,
            source=draft / cwa_argv.GRID_FILE,
            out=draft / cwa_argv.PREVIEW_FILE,
        )
        preview_captured = cwa_cli_run.run_captured(
            folder, preview_argv, cw_read_commands.run_preview
        )
        svg, svg_warnings = cwa_file_actions.read_svg(draft / cwa_argv.PREVIEW_FILE)
        preview_warnings: tuple[str, ...] = ()
        if svg is None and not svg_warnings:
            detail = preview_captured.stderr.strip().splitlines()
            reason = detail[0] if detail else f"exit {preview_captured.exit}"
            preview_warnings = (
                f"round {next_num} saved without a preview SVG: {reason}",
            )
        svg_path = (
            f"{cwa_session.ROUNDS_DIR}/{next_num:0{cwa_session.ROUND_DIGITS}d}/{cwa_argv.PREVIEW_FILE}"
            if (draft / cwa_argv.PREVIEW_FILE).is_file()
            else None
        )
        report_path = f"{cwa_session.ROUNDS_DIR}/{next_num:0{cwa_session.ROUND_DIGITS}d}/{cwa_rounds.REPORT_FILE}"
        result: dict[str, object] = {
            "round": next_num,
            "rows": list(document.rows),
            "strays": strays,
            "svg": svg,
            "svg_path": svg_path,
            "report_path": report_path,
        }
        answer = cwa_envelope.fit_answer(
            "save-grid",
            _EXIT_OK,
            report_text,
            result,
            (*preview_warnings, *svg_warnings),
            svg_omitted=bool(svg_warnings),
        )
        cwa_rounds.publish(folder, draft, next_num)
    return answer


def delete_round(request: cwa_request.Request) -> Answer:
    """Delete a real round folder inside `folder` and keep `current_round` valid."""
    folder = cwa_paths.project_folder(
        cwa_bank_actions.required(request.folder, "folder")
    )
    number = cwa_bank_actions.required(request.round_number, "round")
    if number >= cwa_session.ROUND_LIMIT:
        return Answer(
            exit=_EXIT_REFUSED,
            report=(
                f"round {number} is outside the valid range "
                f"(1..{cwa_session.ROUND_LIMIT - 1})\n"
            ),
            result={},
        )
    target = cwa_session.round_source(folder, number)
    cwa_paths.inside(folder, target)
    if not cwa_paths.is_dir_checked(target, f"round {number}"):
        return Answer(
            exit=_EXIT_REFUSED,
            report=f"round {number} does not exist\n",
            result={},
        )
    try:
        shutil.rmtree(target)
    except OSError as exc:
        raise cwa_errors.RequestError(
            f"could not delete round {number}: {exc}"
        ) from exc
    remaining = cwa_session.round_numbers(folder)
    current = max(remaining, default=0)
    warnings: list[str] = []
    if not cwa_session.is_adopted(folder):
        try:
            session = cwa_session.load_session(folder)
        except cwa_errors.RequestError:
            session = None
        if session is not None:
            if session.current_round in remaining:
                current = session.current_round
            else:
                try:
                    cwa_session.save_session(
                        folder, replace(session, current_round=current)
                    )
                except cwa_errors.RequestError as exc:
                    warnings.append(
                        f"could not save current_round to {cwa_session.SESSION_FILE}: {exc}"
                    )
    return Answer(
        exit=_EXIT_OK,
        report=f"deleted round {number}\n",
        result={"rounds": remaining, "current_round": current},
        warnings=tuple(warnings),
    )


def _unique_backup_name(folder: Path, filename: str = cwa_session.SESSION_FILE) -> str:
    """Return an unused backup filename for a malformed project file."""
    for index in range(1, _MAX_BACKUP_SUFFIX + 1):
        name = f"{filename}.bak" if index == 1 else f"{filename}.bak-{index}"
        if not os.path.lexists(folder / name):
            return name
    raise cwa_errors.RequestError(f"could not pick a backup filename in {folder}")


def _preserve_shape(folder: Path) -> tuple[tuple[str, ...], str | None]:
    """Adopt a valid `shape.txt`, or back up a malformed one before reset."""
    shape_path = folder / cwa_session.SHAPE_FILE
    if not os.path.lexists(shape_path) or cwa_paths.is_link(shape_path):
        return (), None
    cwa_paths.inside(folder, Path(cwa_session.SHAPE_FILE))
    try:
        raw, st_size = cwa_paths.read_verified_bytes(
            shape_path, cw_input.MAX_INPUT_BYTES
        )
    except OSError as exc:
        raise cwa_errors.RequestError(
            f"could not read {cwa_session.SHAPE_FILE}: {exc}"
        ) from exc
    if st_size > cw_input.MAX_INPUT_BYTES or len(raw) > cw_input.MAX_INPUT_BYTES:
        raise cwa_errors.RequestError(
            f"{cwa_session.SHAPE_FILE} exceeds the maximum size for backup"
        )
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        rows: tuple[str, ...] = ()
    else:
        rows = tuple(
            line.rstrip()
            for line in cw_input.editor_lines(text)
            if not line.startswith("#")
        )
    if rows and not cwa_session.mask_problems(rows):
        return rows, None
    shape_backup = _unique_backup_name(folder, cwa_session.SHAPE_FILE)
    backup_path = cwa_paths.inside(folder, Path(shape_backup))
    cwa_bank_extras.write_bytes_atomically(backup_path, raw)
    return (), shape_backup


def reset_session(request: cwa_request.Request) -> Answer:
    """Back up a malformed `session.json` and replace it with defaults preserving rounds."""
    folder = cwa_paths.project_folder(
        cwa_bank_actions.required(request.folder, "folder")
    )
    session_path = folder / cwa_session.SESSION_FILE
    backup_name: str | None = None
    if os.path.lexists(session_path):
        if cwa_paths.is_link(session_path):
            raise cwa_errors.RequestError(
                f"{cwa_session.SESSION_FILE} is a link; refusing to reset it"
            )
        cwa_paths.inside(folder, Path(cwa_session.SESSION_FILE))
        try:
            raw, st_size = cwa_paths.read_verified_bytes(
                session_path, cw_input.MAX_INPUT_BYTES
            )
        except OSError as exc:
            raise cwa_errors.RequestError(
                f"could not back up {cwa_session.SESSION_FILE}: {exc}"
            ) from exc
        if st_size > cw_input.MAX_INPUT_BYTES or len(raw) > cw_input.MAX_INPUT_BYTES:
            raise cwa_errors.RequestError(
                f"{cwa_session.SESSION_FILE} exceeds the maximum size for backup"
            )
        backup_name = _unique_backup_name(folder)
        backup_path = cwa_paths.inside(folder, Path(backup_name))
        cwa_bank_extras.write_bytes_atomically(backup_path, raw)
    preserved_mask, shape_backup = _preserve_shape(folder)
    rounds = cwa_session.round_numbers(folder)
    fresh = replace(
        cwa_schema.default_session(),
        mask=preserved_mask,
        current_round=max(rounds, default=0),
    )
    problems = cwa_session.save_session(folder, fresh)
    backups = [name for name in (backup_name, shape_backup) if name]
    return Answer(
        exit=_EXIT_OK,
        report=(
            f"reset {cwa_session.SESSION_FILE}"
            + (f" (backup: {', '.join(backups)})" if backups else "")
            + "\n"
        ),
        result={
            "session": cwa_schema.session_to_json(fresh),
            "rounds": rounds,
            "backup": backup_name,
            "shape_backup": shape_backup,
            "mask_errors": [
                {"line": problem.line, "reason": problem.reason} for problem in problems
            ],
        },
    )
