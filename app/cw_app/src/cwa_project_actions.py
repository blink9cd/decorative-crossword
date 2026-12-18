"""cwa_project_actions: the eight actions that manage a project rather than run the crossword.

`new-project`, `open-project`, `save-session`, `check-mask`, `bank-answers`,
`read-bank`, `save-bank`, and `command-line`. Each takes a parsed `Request` and
returns an `Answer`; exit 0 is answered, exit 2 a refusal with its reason as the
report, as the crossword's own refusals are. A `RequestError` a handler raises
(a folder that is gone, a path that escapes it) is answered the same way by the
dispatcher.
"""

from __future__ import annotations

import os
import shlex
from collections.abc import Sequence
from pathlib import Path
from typing import TypeVar

import cw_bank
import cw_bank_merge
import cw_emit
import cw_input
import cw_json
import cwa_adopt
import cwa_argv
import cwa_envelope
import cwa_errors
import cwa_paths
import cwa_request
import cwa_schema
import cwa_session

#: Exit codes, as the crossword uses them.
EXIT_OK = 0
EXIT_REFUSED = 2

Answer = cwa_envelope.Answer

#: Whatever type a required request field holds.
_V = TypeVar("_V")


def required(value: _V | None, name: str) -> _V:
    """A field the request parser guarantees for this action."""
    if value is None:  # pragma: no cover - parse_request requires the field first
        raise cwa_errors.RequestError(f"the request carries no {name}")
    return value


def _refused(reason: str) -> Answer:
    """A refusal: exit 2, the reason as the report, no result."""
    return Answer(exit=EXIT_REFUSED, report=f"{reason}\n", result={})


def _mask_errors(
    problems: Sequence[cwa_session.MaskProblem],
) -> list[dict[str, object]]:
    """Mask problems as the reply carries them."""
    return [{"line": problem.line, "reason": problem.reason} for problem in problems]


def _problem_lines(problems: Sequence[cwa_session.MaskProblem]) -> str:
    """One report line per mask problem, naming its line when it has one."""
    return "".join(
        f"mask line {p.line}: {p.reason}\n"
        if p.line is not None
        else f"mask: {p.reason}\n"
        for p in problems
    )


def mask_refusal(session: cwa_schema.Session) -> Answer | None:
    """The refusal for a session whose mask has problems, naming each; None for a good one.

    A command line reads the mask from `shape.txt`, which a mask with problems
    never reaches (`cwa_session.save_session`), so a line built or run with one
    would read another mask than the session's.
    """
    problems = cwa_session.mask_problems(session.mask)
    if not problems:
        return None
    return _refused(f"the mask has problems\n{_problem_lines(problems)}".rstrip("\n"))


#: Entries that leave a folder empty for New project: Finder writes `.DS_Store`
#: into any folder merely opened in it.
_IGNORED_ENTRIES = frozenset({".DS_Store"})


def new_project(request: cwa_request.Request) -> Answer:
    """Make a project skeleton (`session.json`, `rounds/`) in a new or empty folder."""
    folder = required(request.folder, "folder")
    if folder.exists() and not folder.is_dir():
        return _refused(f"{folder} is not a folder")
    try:
        occupied = folder.is_dir() and any(
            entry.name not in _IGNORED_ENTRIES for entry in folder.iterdir()
        )
    except OSError as exc:
        return _refused(f"could not list {folder}: {exc}")
    if occupied:
        return _refused(
            f"{folder} is not empty: a new project needs a folder of its own"
        )
    try:
        folder.mkdir(exist_ok=True)
        (folder / cwa_session.ROUNDS_DIR).mkdir()
    except OSError as exc:
        return _refused(f"could not create the project folder {folder}: {exc}")
    session = cwa_schema.default_session()
    cwa_session.save_session(folder.resolve(), session)
    return Answer(
        exit=EXIT_OK,
        report=f"created the project {folder}\n",
        result={"session": cwa_schema.session_to_json(session)},
    )


def open_project(request: cwa_request.Request) -> Answer:
    """Answer the folder's session, rounds, and mask problems.

    A folder holding `shape.txt` but no `session.json` is adopted, its root
    `grid_source.json`, if any, becoming its first round (`cwa_adopt`).
    """
    folder = cwa_paths.project_folder(required(request.folder, "folder"))
    adopted = cwa_session.is_adopted(folder)
    session = cwa_session.load_session(folder)
    imported: str = ""
    warnings: tuple[str, ...] = ()
    if adopted:
        adoption = cwa_adopt.adopt(folder, session)
        session, imported, warnings = (
            adoption.session,
            adoption.report,
            adoption.warnings,
        )
    verb = "adopted" if adopted else "opened"
    return Answer(
        exit=EXIT_OK,
        report=f"{verb} the project {folder}\n{imported}",
        warnings=warnings,
        result={
            "session": cwa_schema.session_to_json(session),
            "rounds": cwa_session.round_numbers(folder),
            "adopted": adopted,
            # A mask the editor cannot use (too big, ragged) is listed, never
            # refused: the folder opens so the operator can fix it.
            "mask_errors": _mask_errors(cwa_session.mask_problems(session.mask)),
        },
    )


def save_session(request: cwa_request.Request) -> Answer:
    """Write `session.json`, and `shape.txt` when the mask is good; list the mask's problems."""
    folder = cwa_paths.project_folder(required(request.folder, "folder"))
    problems = cwa_session.save_session(folder, required(request.session, "session"))
    report = f"saved {cwa_session.SESSION_FILE}\n"
    if problems:
        report += f"{cwa_session.SHAPE_FILE} not written: the mask has problems\n"
        report += _problem_lines(problems)
    return Answer(
        exit=EXIT_OK, report=report, result={"mask_errors": _mask_errors(problems)}
    )


def check_mask(request: cwa_request.Request) -> Answer:
    """Judge a mask without saving it: exit 0 when good, exit 2 listing its problems."""
    problems = cwa_session.mask_problems(required(request.mask, "mask"))
    return Answer(
        exit=EXIT_REFUSED if problems else EXIT_OK,
        report=_problem_lines(problems) or "the mask is good\n",
        result={"mask_errors": _mask_errors(problems)},
    )


def _bank_result(bank: cw_bank.Bank) -> dict[str, object]:
    """A merged bank's answers and themes, for the pin picker."""
    return {
        "answers": [
            {"answer": entry.answer, "theme": entry.theme, "written": entry.written}
            for entry in bank.entries
        ],
        "themes": {
            key: {"label": info.label, "summary": info.summary}
            for key, info in bank.themes.items()
        },
        "bank_errors": [],
    }


def bank_answers(request: cwa_request.Request) -> Answer:
    """Every answer and theme of the chosen banks, merged as `fill` merges them."""
    folder = required(request.folder, "folder")
    paths = [
        cwa_paths.read_path(folder, bank) for bank in required(request.banks, "banks")
    ]
    try:
        merged = cw_bank_merge.load_banks(paths)
    except cw_bank.BankError as exc:
        return Answer(
            exit=EXIT_REFUSED,
            report=f"{exc}\n",
            result={"answers": [], "themes": {}, "bank_errors": [str(exc)]},
        )
    return Answer(
        exit=EXIT_OK,
        report=(
            f"{len(merged.bank.entries)} "
            f"answer{'' if len(merged.bank.entries) == 1 else 's'} in "
            f"{len(paths)} bank{'' if len(paths) == 1 else 's'}\n"
        ),
        result=_bank_result(merged.bank),
    )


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


def _same_file(first: Path, second: Path) -> bool:
    """Whether `first` and `second` name the same existing inode."""
    try:
        return os.path.samefile(first, second)
    except OSError:
        return False


def _matches_reserved(folder: Path, resolved: Path) -> bool:
    """Whether `resolved` or any ancestor inside `folder` shares a reserved inode."""
    targets = tuple(
        folder / name for name in (*_RESERVED_NAMES, cwa_session.ROUNDS_DIR)
    )
    parts = resolved.relative_to(folder).parts
    candidates = tuple(folder.joinpath(*parts[:i]) for i in range(1, len(parts) + 1))
    return any(
        _same_file(candidate, target) for candidate in candidates for target in targets
    )


def _editable_bank_path(folder: Path, bank: str) -> Path:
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
        relative.parts[0].casefold() == _ROUNDS_DIR_FOLDED
        or (
            len(relative.parts) == 1
            and relative.name.casefold() in _RESERVED_PROJECT_FILES
        )
        or _matches_reserved(folder, resolved)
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


def read_bank(request: cwa_request.Request) -> Answer:
    """Read a project-local word bank's raw UTF-8 text so the operator can edit it."""
    folder = cwa_paths.project_folder(required(request.folder, "folder"))
    bank = required(request.bank, "bank")
    path = _editable_bank_path(folder, bank)
    try:
        size = path.stat().st_size
    except OSError as exc:
        raise cwa_errors.RequestError(f"could not read {bank}: {exc}") from exc
    if size > cwa_envelope.MAX_REPLY_BYTES:
        raise cwa_errors.RequestError(
            f"{bank} is too large to open in the app editor "
            f"({size} bytes exceeds the {cwa_envelope.MAX_REPLY_BYTES}-byte reply limit)"
        )
    try:
        text = cw_input.read_input_text(path)
    except (OSError, UnicodeDecodeError) as exc:
        raise cwa_errors.RequestError(f"could not read {bank}: {exc}") from exc
    answer = Answer(exit=EXIT_OK, report=f"read {bank}\n", result={"text": text})
    # Count the trailing newline cw_app.py prints alongside the ASCII JSON envelope.
    encoded_bytes = len(answer.render("read-bank")) + 1
    if encoded_bytes > cwa_envelope.MAX_REPLY_BYTES:
        raise cwa_errors.RequestError(
            f"{bank} is too large to open in the app editor "
            f"(its {encoded_bytes}-byte JSON reply exceeds the "
            f"{cwa_envelope.MAX_REPLY_BYTES}-byte reply limit)"
        )
    return answer


def save_bank(request: cwa_request.Request) -> Answer:
    """Validate and atomically overwrite an existing project-local word bank."""
    folder = cwa_paths.project_folder(required(request.folder, "folder"))
    bank = required(request.bank, "bank")
    text = required(request.text, "text")
    path = _editable_bank_path(folder, bank)
    if not path.is_file():
        raise cwa_errors.RequestError(f"{bank} is not a bank file")
    try:
        payload = cw_json.loads(text)
    except cw_json.RepeatedKeyError as exc:
        return _refused(f"bank file {bank} {exc}")
    except ValueError as exc:
        return _refused(f"bank file {bank} is not valid JSON: {exc}")
    try:
        cw_bank.parse_bank(payload)
    except cw_bank.BankError as exc:
        return _refused(str(exc))
    try:
        cw_emit.write_atomically(path, text)
    except cw_emit.EmitError as exc:
        raise cwa_errors.RequestError(str(exc)) from exc
    return Answer(exit=EXIT_OK, report=f"saved {bank}\n", result={})


def command_line(request: cwa_request.Request) -> Answer:
    """The next round's `fill` argv, and a line that runs it from a terminal in the folder.

    The text first makes the next round's folder, which `--out` and
    `--preview` write into and the crossword refuses when it is missing, then
    runs `cwa_argv.terminal_line`, so it runs as pasted from a terminal opened
    in the project folder.
    """
    folder = cwa_paths.project_folder(required(request.folder, "folder"))
    session = required(request.session, "session")
    refused = mask_refusal(session)
    if refused is not None:
        return refused
    next_dir = cwa_session.round_dir(folder, cwa_session.next_round(folder))
    argv = cwa_argv.fill_argv(
        session,
        folder,
        source_round=request.source_round,
        out=next_dir / cwa_argv.GRID_FILE,
        preview=next_dir / cwa_argv.PREVIEW_FILE,
    )
    shown_dir = cwa_paths.shown_path(folder, next_dir)
    text = f"mkdir -p {shlex.quote(shown_dir)} && {cwa_argv.terminal_line(argv)}"
    return Answer(exit=EXIT_OK, report=f"{text}\n", result={"argv": argv, "text": text})
