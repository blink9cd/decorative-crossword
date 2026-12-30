"""cwa_bank_actions: project-local bank reading, chunked saving, and word-list import.

Handles `read-bank`, `save-bank`, and `import-words`. Every write lands inside
the open project folder via `cw_emit.write_atomically`, refusing escaping
symlinks, reserved project files, and directories. `read-bank` and `save-bank`
support bounded chunked transfer so banks up to `cw_input.MAX_INPUT_BYTES`
(32 MiB) work smoothly without exceeding the app shell's 1 MiB stdout cap or
4 MiB request cap.
"""

from __future__ import annotations

import hashlib
import json
import os
from collections.abc import Mapping
from pathlib import Path
from typing import TypeVar

import cw_answer
import cw_bank
import cw_emit
import cw_grid
import cw_input
import cw_json
import cw_text
import cwa_argv
import cwa_bank_stage
import cwa_envelope
import cwa_errors
import cwa_paths
import cwa_request
import cwa_session

#: Exit codes, as the crossword uses them.
EXIT_OK = 0
EXIT_REFUSED = 2

Answer = cwa_envelope.Answer

_V = TypeVar("_V")

#: Initial character budget per `read-bank` chunk. Halves automatically when
#: ASCII JSON escaping (`\uXXXX`) would push the reply envelope over 1 MiB.
_READ_CHUNK_CHARS = 512 * 1024

#: Maximum invalid-line samples returned by `import-words` so replies stay compact.
_MAX_INVALID_SAMPLES = 50

#: Maximum raw line characters included in an invalid-sample diagnostic.
_MAX_SAMPLE_TEXT = 80

#: Comment prefix in plain-text word lists, matching `cw_shade` and `cw_excluded_terms`.
_COMMENT_PREFIX = "#"

#: Project-root files owned by the app or CLI rather than a word bank (casefolded
#: so Unicode-folding filesystems such as macOS APFS, where U+017F folds to s,
#: cannot bypass the check).
_RESERVED_NAMES = (
    cwa_session.SESSION_FILE,
    cwa_session.SHAPE_FILE,
    cwa_argv.GRID_FILE,
)
_RESERVED_PROJECT_FILES = frozenset(name.casefold() for name in _RESERVED_NAMES)
_ROUNDS_DIR_FOLDED = cwa_session.ROUNDS_DIR.casefold()
_REPORTS_DIR_FOLDED = cwa_session.REPORT_DIR.casefold()


def required(value: _V | None, name: str) -> _V:
    """A field the request parser guarantees for this action."""
    if value is None:  # pragma: no cover - parse_request requires the field first
        raise cwa_errors.RequestError(f"the request carries no {name}")
    return value


def refused(reason: str, result: Mapping[str, object] | None = None) -> Answer:
    """A refusal: exit 2, the reason as the report, and optional structured details."""
    return Answer(exit=EXIT_REFUSED, report=f"{reason}\n", result=result or {})


def _utf8_size(text: str, label: str) -> int:
    """UTF-8 byte length of `text`, raising RequestError on lone surrogates."""
    try:
        return len(text.encode("utf-8"))
    except UnicodeEncodeError as exc:
        raise cwa_errors.RequestError(f"{label} is not valid UTF-8: {exc}") from exc


def _same_file(first: Path, second: Path) -> bool:
    """Whether `first` and `second` name the same existing inode."""
    try:
        return os.path.samefile(first, second)
    except OSError:
        return False


def matches_reserved(folder: Path, resolved: Path) -> bool:
    """Whether `resolved` or any ancestor inside `folder` shares a reserved inode."""
    targets = tuple(
        folder / name
        for name in (*_RESERVED_NAMES, cwa_session.ROUNDS_DIR, cwa_session.REPORT_DIR)
    )
    parts = resolved.relative_to(folder).parts
    candidates = tuple(folder.joinpath(*parts[:i]) for i in range(1, len(parts) + 1))
    return any(
        _same_file(candidate, target) for candidate in candidates for target in targets
    )


def editable_bank_path(folder: Path, bank: str) -> Path:
    """`bank` resolved inside `folder`, refusing roots, folders, and project files."""
    try:
        resolved = cwa_paths.inside(folder, Path(bank))
    except cwa_errors.RequestError as exc:
        if "resolves outside" in str(exc):
            raise cwa_errors.RequestError(
                f"{bank} resolves outside the project folder {folder}; "
                "only banks inside it can be edited"
            ) from exc
        raise
    if resolved == folder:
        raise cwa_errors.RequestError(
            f"{bank} is the project folder itself, not a bank file"
        )
    relative = resolved.relative_to(folder)
    if (
        relative.parts[0].casefold() in (_ROUNDS_DIR_FOLDED, _REPORTS_DIR_FOLDED)
        or (
            len(relative.parts) == 1
            and relative.name.casefold() in _RESERVED_PROJECT_FILES
        )
        or matches_reserved(folder, resolved)
    ):
        raise cwa_errors.RequestError(f"{bank} is a project file, not a word bank")
    if resolved.suffix.lower() != ".json":
        raise cwa_errors.RequestError(f"{bank} must be a .json bank file")
    try:
        is_directory = resolved.is_dir()
    except OSError as exc:
        raise cwa_errors.RequestError(f"could not inspect {bank}: {exc}") from exc
    if is_directory:
        raise cwa_errors.RequestError(f"{bank} is a folder, not a bank file")
    return resolved


def _bounded_read_answer(bank: str, text: str, offset: int, digest: str) -> Answer:
    """Build one `read-bank` reply from `offset`, guaranteed within `MAX_REPLY_BYTES`."""
    total = len(text)
    remaining = total - offset
    take = min(remaining, _READ_CHUNK_CHARS)
    while True:
        end = offset + take
        answer = Answer(
            exit=EXIT_OK,
            report=f"read {bank}\n",
            result={
                "text": text[offset:end],
                "next_offset": end,
                "total_chars": total,
                "done": end >= total,
                "sha256": digest,
            },
        )
        try:
            answer.render("read-bank")
        except cwa_envelope.ReplyTooLargeError:
            if (
                take <= 1
            ):  # pragma: no cover - single char + envelope is ~200 bytes << 1 MiB
                raise cwa_errors.RequestError(
                    f"{bank} cannot fit inside the "
                    f"{cwa_envelope.MAX_REPLY_BYTES}-byte reply limit"
                ) from None
            take = max(1, take // 2)
        else:
            return answer


def _read_bank_text_verbatim(path: Path, bank: str) -> tuple[str, str] | Answer:
    """Read `path` via verified-open, preserving line endings; returns `(text, sha256)` or repairable Answer."""
    try:
        raw_bytes, st_size = cwa_paths.read_verified_bytes(
            path, cw_input.MAX_INPUT_BYTES
        )
    except OSError as exc:
        raise cwa_errors.RequestError(f"could not read {bank}: {exc}") from exc
    if st_size > cw_input.MAX_INPUT_BYTES or len(raw_bytes) > cw_input.MAX_INPUT_BYTES:
        raise cwa_errors.RequestError(
            f"could not read {bank}: {path} is larger than the "
            f"{cw_input.MAX_INPUT_BYTES // (1024 * 1024)} MiB an input file may be"
        )
    if raw_bytes.startswith(b"\xef\xbb\xbf"):
        return refused(
            f"could not read {bank}: {path} begins with a byte-order mark (U+FEFF); "
            "repair it as UTF-8 without one",
            result={"repairable": "bom"},
        )
    try:
        text = raw_bytes.decode("utf-8")
    except UnicodeDecodeError as exc:
        return refused(
            f"could not read {bank}: {exc}",
            result={"repairable": "utf8"},
        )
    return text, hashlib.sha256(raw_bytes).hexdigest()


def read_bank(request: cwa_request.Request) -> Answer:
    """Read a project-local word bank's UTF-8 text in bounded chunks up to 32 MiB.

    Preserves line endings verbatim so editing and saving does not rewrite CRLF
    files to LF. Because `cw_app` runs one process per action, each chunk call
    re-reads and hashes the file to enforce `expected_sha256` against mid-read
    concurrent edits (at most ~64 sequential local reads at the 32 MiB cap).
    """
    folder = cwa_paths.project_folder(required(request.folder, "folder"))
    bank = required(request.bank, "bank")
    path = editable_bank_path(folder, bank)
    loaded = _read_bank_text_verbatim(path, bank)
    if isinstance(loaded, Answer):
        return loaded
    text, digest = loaded
    if request.expected_sha256 is not None and request.expected_sha256 != digest:
        raise cwa_errors.RequestError(
            f"{bank} changed on disk while reading; try opening it again"
        )
    offset = 0 if request.offset is None else request.offset
    if offset > len(text):
        raise cwa_errors.RequestError(
            f"offset {offset} is past the end of {bank} ({len(text)} characters)"
        )
    return _bounded_read_answer(bank, text, offset, digest)


def _validate_and_write_bank(
    folder: Path,
    path: Path,
    bank: str,
    text: str,
    request_banks: tuple[str, ...] | None,
) -> Answer:
    """Validate `text` as a JSON word bank (merging session themes) and write atomically."""
    encoded_size = _utf8_size(text, bank)
    if encoded_size > cw_input.MAX_INPUT_BYTES:
        raise cwa_errors.RequestError(
            f"{bank} is larger than the {cw_input.MAX_INPUT_BYTES} bytes a bank may be"
        )
    try:
        payload = cw_json.loads(text)
    except cw_json.RepeatedKeyError as exc:
        return refused(f"bank file {bank} {exc}")
    except ValueError as exc:
        return refused(f"bank file {bank} is not valid JSON: {exc}")
    import cwa_bank_extras

    declared = cwa_bank_extras.session_declared_themes(
        folder, path, payload, request_banks
    )
    if isinstance(declared, Answer):
        return declared
    try:
        cw_bank.parse_bank(payload, declared=declared)
    except cw_bank.BankError as exc:
        return refused(str(exc))
    try:
        cw_emit.write_atomically(path, text)
    except cw_emit.EmitError as exc:
        raise cwa_errors.RequestError(str(exc)) from exc
    return Answer(exit=EXIT_OK, report=f"saved {bank}\n", result={})


def save_bank(request: cwa_request.Request) -> Answer:
    """Validate and atomically overwrite an existing project-local word bank."""
    folder = cwa_paths.project_folder(required(request.folder, "folder"))
    bank = required(request.bank, "bank")
    text = required(request.text, "text")
    path = editable_bank_path(folder, bank)
    if not cwa_paths.is_file_checked(path, bank):
        raise cwa_errors.RequestError(f"{bank} is not a bank file")
    if request.chunk_id is None:
        if request.chunk_index is not None or request.done is not None:
            raise cwa_errors.RequestError("chunk_index and done require chunk_id")
        return _validate_and_write_bank(folder, path, bank, text, request.banks)
    if request.chunk_index is None:
        raise cwa_errors.RequestError("chunk_id requires chunk_index")
    done = True if request.done is None else request.done
    normalized_bank = path.relative_to(folder).as_posix()
    combined, total_bytes = cwa_bank_stage.stage_chunk(
        folder,
        request.chunk_id,
        normalized_bank,
        bank,
        text,
        request.chunk_index,
        done=done,
    )
    if combined is None:
        return Answer(
            exit=EXIT_OK,
            report=f"staged chunk {request.chunk_index} for {bank}\n",
            result={"staged_bytes": total_bytes},
        )
    return _validate_and_write_bank(folder, path, bank, combined, request.banks)


def _read_import_source(folder: Path, request: cwa_request.Request) -> str:
    """Read word-list text from either `source_path` or `words_text`."""
    if request.source_path is None and request.words_text is None:
        raise cwa_errors.RequestError(
            "import-words needs either source_path or words_text"
        )
    if request.source_path is not None and request.words_text is not None:
        raise cwa_errors.RequestError(
            "import-words accepts source_path or words_text, not both"
        )
    if request.source_path is not None:
        source = cwa_paths.read_path(folder, request.source_path)
        try:
            return cw_input.read_input_text(source)
        except (OSError, UnicodeDecodeError) as exc:
            raise cwa_errors.RequestError(
                f"could not read word list {request.source_path}: {exc}"
            ) from exc
    words_text = required(request.words_text, "words_text")
    if _utf8_size(words_text, "word list") > cw_input.MAX_INPUT_BYTES:
        raise cwa_errors.RequestError(
            f"word list is larger than the {cw_input.MAX_INPUT_BYTES} bytes allowed"
        )
    return words_text


def _load_import_target(
    folder: Path,
    path: Path,
    bank: str,
    *,
    create: bool,
    request_banks: tuple[str, ...] | None,
) -> (
    tuple[
        dict[str, object],
        list[dict[str, object]],
        set[str],
        Mapping[str, cw_bank.ThemeInfo] | None,
    ]
    | Answer
):
    """Prepare `(themes_raw, entries_raw, seen_grid, declared)` for creation or merge."""
    if create:
        if cwa_paths.exists_or_link_checked(path, bank):
            return refused(
                f"{bank} already exists; choose a new filename or import into the existing bank"
            )
        if not cwa_paths.is_dir_checked(path.parent, bank):
            raise cwa_errors.RequestError(f"parent folder for {bank} does not exist")
        return {}, [], set(), None
    if not cwa_paths.is_file_checked(path, bank):
        raise cwa_errors.RequestError(f"{bank} is not a bank file")
    import cwa_bank_extras

    try:
        payload = cw_bank.read_bank_payload(path)
    except cw_bank.BankError as exc:
        return refused(str(exc))
    declared = cwa_bank_extras.session_declared_themes(
        folder, path, payload, request_banks
    )
    if isinstance(declared, Answer):
        return declared
    try:
        existing = cw_bank.parse_bank(payload, declared=declared)
    except cw_bank.BankError as exc:
        return refused(str(exc))
    assert isinstance(payload, dict)
    themes_raw = dict(payload["themes"])
    entries_raw = [dict(entry) for entry in payload["entries"]]
    seen_grid = {entry.answer for entry in existing.entries}
    return themes_raw, entries_raw, seen_grid, declared


def _visible_sample(text: str) -> str:
    """`cw_text.visible` plus Unicode line/paragraph separators for single-line UI items."""
    return (
        cw_text.visible(text).replace("\u2028", r"\u2028").replace("\u2029", r"\u2029")
    )


def _parse_word_lines(
    source_text: str,
    seen_grid: set[str],
    entries_raw: list[dict[str, object]],
) -> tuple[int, int, int, list[dict[str, object]]]:
    """Validate and append word-list lines; return `(imported, duplicates, invalid, samples)`."""
    imported = 0
    duplicates = 0
    invalid = 0
    samples: list[dict[str, object]] = []
    for line_no, raw_line in enumerate(cw_input.editor_lines(source_text), start=1):
        stripped = raw_line.strip(" ")
        if not stripped or stripped.startswith(_COMMENT_PREFIX):
            continue
        has_bad_ws = any(char.isspace() and char != " " for char in stripped)
        normalized = " ".join(part for part in stripped.split(" ") if part).upper()
        if has_bad_ws or not cw_answer.is_spelling(normalized):
            invalid += 1
            if len(samples) < _MAX_INVALID_SAMPLES:
                samples.append(
                    {
                        "line": line_no,
                        "text": _visible_sample(stripped[:_MAX_SAMPLE_TEXT]),
                        "reason": f"must be {cw_answer.SPELLING_RULE}",
                    }
                )
            continue
        grid = cw_answer.grid_form(normalized)
        if len(grid) < cw_grid.MIN_RUN:
            invalid += 1
            if len(samples) < _MAX_INVALID_SAMPLES:
                samples.append(
                    {
                        "line": line_no,
                        "text": _visible_sample(stripped[:_MAX_SAMPLE_TEXT]),
                        "reason": f"must be at least {cw_grid.MIN_RUN} letters long",
                    }
                )
            continue
        if grid in seen_grid:
            duplicates += 1
            continue
        seen_grid.add(grid)
        entries_raw.append({"answer": normalized})
        imported += 1
    return imported, duplicates, invalid, samples


def import_words(request: cwa_request.Request) -> Answer:
    """Import a word list or dictionary into a new or existing project-local bank."""
    folder = cwa_paths.project_folder(required(request.folder, "folder"))
    bank = required(request.bank, "bank")
    create = bool(request.create)
    path = editable_bank_path(folder, bank)
    normalized_bank = path.relative_to(folder).as_posix()
    source_text = _read_import_source(folder, request)
    loaded = _load_import_target(
        folder, path, normalized_bank, create=create, request_banks=request.banks
    )
    if isinstance(loaded, Answer):
        return loaded
    themes_raw, entries_raw, seen_grid, declared = loaded
    imported, duplicates, invalid, samples = _parse_word_lines(
        source_text, seen_grid, entries_raw
    )
    summary: dict[str, object] = {
        "bank": normalized_bank,
        "created": create,
        "imported": imported,
        "duplicates": duplicates,
        "invalid": invalid,
        "invalid_samples": samples,
        "total_entries": len(entries_raw),
    }
    if create and imported == 0:
        return refused(
            f"no valid words to import into {normalized_bank} "
            f"({duplicates} duplicate, {invalid} invalid)",
            result=summary,
        )
    if imported > 0:
        payload = {"themes": themes_raw, "entries": entries_raw}
        cw_bank.parse_bank(payload, declared=declared)
        serialized = json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
        if _utf8_size(serialized, normalized_bank) > cw_input.MAX_INPUT_BYTES:
            raise cwa_errors.RequestError(
                f"{normalized_bank} would exceed the {cw_input.MAX_INPUT_BYTES} bytes "
                "a bank may be"
            )
        try:
            cw_emit.write_atomically(path, serialized)
        except cw_emit.EmitError as exc:
            raise cwa_errors.RequestError(str(exc)) from exc
    report = (
        f"imported {imported} word{'' if imported == 1 else 's'} into {normalized_bank} "
        f"({duplicates} duplicate, {invalid} invalid; {len(entries_raw)} total)\n"
    )
    return Answer(exit=EXIT_OK, report=report, result=summary)
