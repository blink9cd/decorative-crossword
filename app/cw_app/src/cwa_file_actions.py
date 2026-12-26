"""cwa_file_actions: full report reading, plain-text lists, and mask importing.

Handles `read-report`, `read-list`, `save-list`, and `read-mask`, plus the
`.reports/` persistence helpers used by `cwa_run_actions` for `gaps`, `shade`,
and `preview` reports and active SVG renders.
"""

from __future__ import annotations

import hashlib
import os
from pathlib import Path

import cw_emit
import cw_grid_document
import cw_input
import cwa_argv
import cwa_bank_actions
import cwa_envelope
import cwa_errors
import cwa_paths
import cwa_request
import cwa_schema
import cwa_session

Answer = cwa_envelope.Answer

_EXIT_OK = cwa_bank_actions.EXIT_OK
_EXIT_REFUSED = cwa_bank_actions.EXIT_REFUSED

#: Hidden folder at the project root holding the latest `gaps`/`shade`/`preview`
#: reports and SVG renders so `rounds/NNN/` stays untouched by read actions.
REPORT_DIR = ".reports"

#: Allowed plain-text companion list extensions (matching the GUI chooser).
LIST_EXTENSIONS = frozenset({".txt", ".lst", ".dict", ".words", ".csv"})

#: Valid `kind` values for `read-report` and `persist_report`/`persist_svg`.
REPORT_KINDS = frozenset({"gaps", "shade", "preview"})

#: Initial chunk size for `read-report` and `read-list` replies (halves automatically
#: when JSON escaping would push the envelope over `MAX_REPLY_BYTES`).
_READ_CHUNK_CHARS = 512 * 1024

#: Reserved project-root names that plain-text list editing must never touch.
_RESERVED_NAMES = (
    cwa_session.SESSION_FILE,
    cwa_session.SHAPE_FILE,
    cwa_argv.GRID_FILE,
)
_RESERVED_FOLDED = frozenset(name.casefold() for name in _RESERVED_NAMES)
_ROUNDS_FOLDED = cwa_session.ROUNDS_DIR.casefold()
_REPORTS_FOLDED = REPORT_DIR.casefold()

#: Line comment prefix used by the CLI's mask reader.
_COMMENT = "#"


def _ensure_reports_dir(folder: Path) -> Path:
    """Return `folder/.reports`, refusing symlinks at or escaping `.reports`."""
    raw = folder / REPORT_DIR
    if cwa_paths.is_link(raw):
        raise cwa_errors.RequestError(f"{REPORT_DIR} is a link, not a folder")
    resolved = cwa_paths.inside(folder, Path(REPORT_DIR))
    try:
        resolved.mkdir(exist_ok=True)
    except OSError as exc:
        raise cwa_errors.RequestError(f"could not create {REPORT_DIR}: {exc}") from exc
    return resolved


def persist_report(folder: Path, kind: str, text: str) -> str:
    """Atomically save `kind`'s latest full report inside `.reports/`; return relative path."""
    reports = _ensure_reports_dir(folder)
    filename = f"last-{kind}.txt"
    raw = reports / filename
    if cwa_paths.is_link(raw):
        raise cwa_errors.RequestError(f"{REPORT_DIR}/{filename} is a link")
    target = cwa_paths.inside(folder, raw)
    try:
        cw_emit.write_atomically(target, text)
    except cw_emit.EmitError as exc:
        raise cwa_errors.RequestError(str(exc)) from exc
    return f"{REPORT_DIR}/{filename}"


def read_svg(path: Path) -> tuple[str | None, tuple[str, ...]]:
    """The SVG a run drew (bounded by `SVG_BUDGET`), plus any omission warning."""
    try:
        raw_bytes, st_size = cwa_paths.read_verified_bytes(
            path, cwa_envelope.SVG_BUDGET
        )
    except FileNotFoundError:
        return None, ()
    if st_size > cwa_envelope.SVG_BUDGET or len(raw_bytes) > cwa_envelope.SVG_BUDGET:
        return None, (cwa_envelope.SVG_OMITTED_WARNING,)
    return raw_bytes.decode("utf-8"), ()


def mask_agrees_with_round(
    folder: Path, session: cwa_schema.Session, round_number: int
) -> tuple[bool, str | None]:
    """Whether `session.mask` matches round `round_number`'s grid size (and any warning)."""
    if not session.mask:
        return False, None
    grid_path = cwa_session.round_source(folder, round_number) / cwa_argv.GRID_FILE
    try:
        document = cw_grid_document.load_document(grid_path)
    except cw_emit.EmitError:
        return True, None
    grid_rows = len(document.rows)
    grid_cols = max((len(row) for row in document.rows), default=0)
    mask_rows = len(session.mask)
    mask_cols = max((len(row) for row in session.mask), default=0)
    if (mask_rows, mask_cols) != (grid_rows, grid_cols):
        return (
            False,
            f"skipped --mask {cwa_session.SHAPE_FILE}: round {round_number} is "
            f"{grid_rows}x{grid_cols} while the mask is {mask_rows}x{mask_cols}",
        )
    return True, None


def persist_svg(folder: Path, kind: str, svg_text: str) -> str:
    """Atomically save `kind`'s latest SVG inside `.reports/`; return relative path."""
    reports = _ensure_reports_dir(folder)
    filename = f"last-{kind}.svg"
    raw = reports / filename
    if cwa_paths.is_link(raw):
        raise cwa_errors.RequestError(f"{REPORT_DIR}/{filename} is a link")
    target = cwa_paths.inside(folder, raw)
    try:
        cw_emit.write_atomically(target, svg_text)
    except cw_emit.EmitError as exc:
        raise cwa_errors.RequestError(str(exc)) from exc
    return f"{REPORT_DIR}/{filename}"


def _bounded_text_chunk(
    action: str,
    label: str,
    text: str,
    offset: int,
    digest: str,
    *,
    extra: dict[str, object] | None = None,
) -> Answer:
    """Return one chunked text reply guaranteed to fit inside `MAX_REPLY_BYTES`."""
    total = len(text)
    take = min(total - offset, _READ_CHUNK_CHARS)
    while True:
        end = offset + take
        result: dict[str, object] = {
            "text": text[offset:end],
            "next_offset": end,
            "total_chars": total,
            "done": end >= total,
            "sha256": digest,
        }
        if extra:
            result.update(extra)
        answer = Answer(exit=_EXIT_OK, report=f"read {label}\n", result=result)
        try:
            answer.render(action)
        except cwa_envelope.ReplyTooLargeError:
            if take <= 1:  # pragma: no cover - single char + envelope << 1 MiB
                raise cwa_errors.RequestError(
                    f"{label} cannot fit inside the "
                    f"{cwa_envelope.MAX_REPLY_BYTES}-byte reply limit"
                ) from None
            take = max(1, take // 2)
        else:
            return answer


def _read_utf8_verified(path: Path, label: str) -> tuple[str, str]:
    """Read `path` safely preserving line endings verbatim; returns `(text, sha256)`."""
    try:
        raw, st_size = cwa_paths.read_verified_bytes(path, cw_input.MAX_INPUT_BYTES)
    except OSError as exc:
        raise cwa_errors.RequestError(f"could not read {label}: {exc}") from exc
    if st_size > cw_input.MAX_INPUT_BYTES or len(raw) > cw_input.MAX_INPUT_BYTES:
        raise cwa_errors.RequestError(
            f"could not read {label}: file exceeds the "
            f"{cw_input.MAX_INPUT_BYTES // (1024 * 1024)} MiB limit"
        )
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise cwa_errors.RequestError(f"could not read {label}: {exc}") from exc
    return text, hashlib.sha256(raw).hexdigest()


def read_report(request: cwa_request.Request) -> Answer:
    """Read a round's `report.txt` or `.reports/last-<kind>.txt` in bounded chunks."""
    folder = cwa_paths.project_folder(
        cwa_bank_actions.required(request.folder, "folder")
    )
    round_number = request.round_number
    kind = request.kind
    if round_number is None and kind is None:
        raise cwa_errors.RequestError("read-report needs either round or kind")
    if round_number is not None and kind is not None:
        raise cwa_errors.RequestError("read-report accepts round or kind, not both")
    if round_number is not None:
        round_dir = cwa_session.round_source(folder, round_number)
        rel_path = f"{cwa_session.ROUNDS_DIR}/{round_dir.name}/report.txt"
        raw_path = round_dir / "report.txt"
        if cwa_paths.is_link(raw_path):
            raise cwa_errors.RequestError(f"{rel_path} is a link")
        path = cwa_paths.inside(folder, raw_path)
    else:
        assert kind is not None
        if kind not in REPORT_KINDS:
            raise cwa_errors.RequestError(
                f"kind must be one of {', '.join(sorted(REPORT_KINDS))}"
            )
        rel_path = f"{REPORT_DIR}/last-{kind}.txt"
        raw_reports = folder / REPORT_DIR
        if cwa_paths.is_link(raw_reports):
            raise cwa_errors.RequestError(f"{REPORT_DIR} is a link, not a folder")
        reports = cwa_paths.inside(folder, Path(REPORT_DIR))
        if not reports.is_dir():
            return Answer(
                exit=_EXIT_REFUSED,
                report=f"no saved report at {rel_path}\n",
                result={},
            )
        raw_path = reports / f"last-{kind}.txt"
        if cwa_paths.is_link(raw_path):
            raise cwa_errors.RequestError(f"{rel_path} is a link")
        path = cwa_paths.inside(folder, raw_path)
    if not os.path.lexists(path):
        return Answer(
            exit=_EXIT_REFUSED,
            report=f"no saved report at {rel_path}\n",
            result={},
        )
    text, digest = _read_utf8_verified(path, rel_path)
    if request.expected_sha256 is not None and request.expected_sha256 != digest:
        raise cwa_errors.RequestError(
            f"{rel_path} changed on disk while reading; try opening it again"
        )
    offset = 0 if request.offset is None else request.offset
    if offset > len(text):
        raise cwa_errors.RequestError(
            f"offset {offset} is past the end of {rel_path} ({len(text)} characters)"
        )
    return _bounded_text_chunk(
        "read-report", rel_path, text, offset, digest, extra={"path": rel_path}
    )


def _same_file(first: Path, second: Path) -> bool:
    """Whether `first` and `second` share an inode."""
    try:
        return os.path.samefile(first, second)
    except OSError:
        return False


def editable_list_path(folder: Path, list_path: str) -> Path:
    """`list_path` resolved inside `folder`, refusing reserved files and bad extensions."""
    if cwa_paths.is_link(folder / list_path):
        raise cwa_errors.RequestError(f"{list_path} is a link, not a list file")
    resolved = cwa_paths.inside(folder, Path(list_path))
    if resolved == folder:
        raise cwa_errors.RequestError(
            f"{list_path} is the project folder itself, not a list file"
        )
    relative = resolved.relative_to(folder)
    top_folded = relative.parts[0].casefold()
    if (
        top_folded in (_ROUNDS_FOLDED, _REPORTS_FOLDED)
        or (len(relative.parts) == 1 and relative.name.casefold() in _RESERVED_FOLDED)
        or any(_same_file(resolved, folder / name) for name in _RESERVED_NAMES)
    ):
        raise cwa_errors.RequestError(f"{list_path} is a project file, not a word list")
    if resolved.suffix.lower() not in LIST_EXTENSIONS:
        allowed = ", ".join(sorted(LIST_EXTENSIONS))
        raise cwa_errors.RequestError(
            f"{list_path} must use a plain-text list extension ({allowed})"
        )
    if resolved.is_dir():
        raise cwa_errors.RequestError(f"{list_path} is a folder, not a list file")
    return resolved


def read_list(request: cwa_request.Request) -> Answer:
    """Read a project-local plain-text list file in bounded chunks."""
    folder = cwa_paths.project_folder(
        cwa_bank_actions.required(request.folder, "folder")
    )
    rel = cwa_bank_actions.required(request.path, "path")
    target = editable_list_path(folder, rel)
    normalized = target.relative_to(folder).as_posix()
    text, digest = _read_utf8_verified(target, normalized)
    if request.expected_sha256 is not None and request.expected_sha256 != digest:
        raise cwa_errors.RequestError(
            f"{normalized} changed on disk while reading; try opening it again"
        )
    offset = 0 if request.offset is None else request.offset
    if offset > len(text):
        raise cwa_errors.RequestError(
            f"offset {offset} is past the end of {normalized} ({len(text)} characters)"
        )
    return _bounded_text_chunk(
        "read-list", normalized, text, offset, digest, extra={"path": normalized}
    )


def save_list(request: cwa_request.Request) -> Answer:
    """Create or atomically overwrite a project-local plain-text list file."""
    folder = cwa_paths.project_folder(
        cwa_bank_actions.required(request.folder, "folder")
    )
    rel = cwa_bank_actions.required(request.path, "path")
    text = cwa_bank_actions.required(request.text, "text")
    create = bool(request.create)
    target = editable_list_path(folder, rel)
    normalized = target.relative_to(folder).as_posix()
    try:
        encoded_size = len(text.encode("utf-8"))
    except UnicodeEncodeError as exc:
        raise cwa_errors.RequestError(
            f"{normalized} is not valid UTF-8: {exc}"
        ) from exc
    if encoded_size > cw_input.MAX_INPUT_BYTES:
        raise cwa_errors.RequestError(
            f"{normalized} is larger than the {cw_input.MAX_INPUT_BYTES} bytes allowed"
        )
    if create:
        if os.path.lexists(target):
            return cwa_bank_actions.refused(
                f"{normalized} already exists; choose a new filename or edit it"
            )
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            raise cwa_errors.RequestError(
                f"could not create parent folder for {normalized}: {exc}"
            ) from exc
    elif not target.is_file():
        raise cwa_errors.RequestError(f"{normalized} is not an existing list file")
    try:
        cw_emit.write_atomically(target, text)
    except cw_emit.EmitError as exc:
        raise cwa_errors.RequestError(str(exc)) from exc
    return Answer(
        exit=_EXIT_OK,
        report=f"saved {normalized}\n",
        result={"path": normalized},
    )


def read_mask(request: cwa_request.Request) -> Answer:
    """Read a mask file, dropping `#` comments and trimming trailing spaces."""
    folder = cwa_paths.project_folder(
        cwa_bank_actions.required(request.folder, "folder")
    )
    rel = cwa_bank_actions.required(request.path, "path")
    source = cwa_paths.read_path(folder, rel)
    try:
        text = cw_input.read_input_text(source)
    except (OSError, UnicodeDecodeError) as exc:
        raise cwa_errors.RequestError(f"could not read mask {rel}: {exc}") from exc
    rows = [
        line.rstrip()
        for line in cw_input.editor_lines(text)
        if not line.startswith(_COMMENT)
    ]
    if cwa_envelope.encoded_size(rows) > cwa_envelope.MASK_BUDGET:
        return Answer(
            exit=_EXIT_OK,
            report=f"read mask {rel}\n",
            result={
                "rows": [],
                "mask_errors": [
                    {
                        "line": None,
                        "reason": (
                            "the oversized mask was omitted from the reply; "
                            "fix the mask file or draw a new mask"
                        ),
                    }
                ],
            },
        )
    problems = cwa_session.mask_problems(rows)
    return Answer(
        exit=_EXIT_OK,
        report=f"read mask {rel}\n",
        result={
            "rows": rows,
            "mask_errors": [
                {"line": problem.line, "reason": problem.reason} for problem in problems
            ],
        },
    )
