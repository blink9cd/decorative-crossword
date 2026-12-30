"""cwa_project_actions: the six core project actions, plus 13 re-exported siblings.

Defines `new-project`, `open-project`, `save-session`, `check-mask`,
`bank-answers`, and `command-line`, and re-exports the bank, file, and grid
actions (`read-bank`, `save-bank`, `import-words`, `copy-bank`, `repair-bank`,
`read-report`, `read-list`, `save-list`, `read-mask`, `read-grid`, `save-grid`,
`delete-round`, and `reset-session`) so callers share one surface. Each takes
a parsed `Request` and returns an `Answer`; exit 0 is answered, exit 2 a
refusal with its reason as the report, as the crossword's own refusals are. A
`RequestError` a handler raises (a folder that is gone, a path that escapes it)
is answered the same way by the dispatcher.
"""

from __future__ import annotations

import shlex
from collections.abc import Sequence
from dataclasses import replace
from typing import TypeVar

import cw_bank
import cw_bank_merge
import cwa_adopt
import cwa_argv
import cwa_bank_actions
import cwa_bank_extras
import cwa_envelope
import cwa_errors
import cwa_file_actions
import cwa_grid_actions
import cwa_paths
import cwa_request
import cwa_schema
import cwa_session

#: Re-exported actions so callers and tests have one project-action surface.
read_bank = cwa_bank_actions.read_bank
save_bank = cwa_bank_actions.save_bank
import_words = cwa_bank_actions.import_words
copy_bank = cwa_bank_extras.copy_bank
repair_bank = cwa_bank_extras.repair_bank
read_report = cwa_file_actions.read_report
read_list = cwa_file_actions.read_list
save_list = cwa_file_actions.save_list
read_mask = cwa_file_actions.read_mask
read_grid = cwa_grid_actions.read_grid
save_grid = cwa_grid_actions.save_grid
delete_round = cwa_grid_actions.delete_round
reset_session = cwa_grid_actions.reset_session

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
    try:
        not_a_folder = folder.exists() and not folder.is_dir()
    except OSError as exc:
        return _refused(f"could not inspect {folder}: {exc}")
    if not_a_folder:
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
    try:
        session = cwa_session.load_session(folder)
    except cwa_errors.RequestError as exc:
        if not adopted:
            return Answer(
                exit=EXIT_REFUSED,
                report=f"{cwa_envelope.bounded_reason(str(exc))}\n",
                result={"session_malformed": True},
            )
        raise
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
    mask_errors = _mask_errors(cwa_session.mask_problems(session.mask))
    mask_omitted = cwa_envelope.encoded_size(session.mask) > cwa_envelope.MASK_BUDGET
    if mask_omitted:
        session = replace(session, mask=())
        warnings = cwa_envelope.bounded_warnings(
            (
                "the oversized mask was omitted from the reply; "
                "fix shape.txt or draw a new mask",
                *warnings,
            )
        )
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
            "mask_errors": mask_errors,
            "mask_omitted": mask_omitted,
        },
    )


def save_session(request: cwa_request.Request) -> Answer:
    """Write `session.json`, and `shape.txt` when the mask is good; list the mask's problems."""
    folder = cwa_paths.project_folder(required(request.folder, "folder"))
    problems = cwa_session.save_session(
        folder,
        required(request.session, "session"),
        preserve_mask=bool(request.preserve_mask),
    )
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


#: Default and maximum page sizes for `bank-answers`, keeping replies well under
#: `MAX_REPLY_BYTES` and keeping the browser DOM responsive on huge banks.
DEFAULT_BANK_ANSWERS_LIMIT = 200
MAX_BANK_ANSWERS_LIMIT = 1000

#: Encoded byte budget for theme metadata inside a `bank-answers` reply.
_THEMES_BUDGET = 256 * 1024


def _bounded_themes(bank: cw_bank.Bank) -> tuple[dict[str, dict[str, str]], bool]:
    """Merged bank's themes within `_THEMES_BUDGET` encoded bytes, and whether cut."""
    themes: dict[str, dict[str, str]] = {}
    used = 2
    for key, info in bank.themes.items():
        record = {"label": info.label, "summary": info.summary}
        used += cwa_envelope.encoded_size(key) + cwa_envelope.encoded_size(record) + 4
        if used > _THEMES_BUDGET:
            return themes, True
        themes[key] = record
    return themes, False


def _bounded_bank_answers(
    bank: cw_bank.Bank, path_count: int, offset: int, limit: int
) -> Answer:
    """Build one `bank-answers` page from `offset`, guaranteed within `MAX_REPLY_BYTES`."""
    total = len(bank.entries)
    themes, themes_cut = _bounded_themes(bank)
    warnings: tuple[str, ...] = (
        ("themes were truncated to fit the app's reply",) if themes_cut else ()
    )
    report = (
        f"{total} answer{'' if total == 1 else 's'} in "
        f"{path_count} bank{'' if path_count == 1 else 's'}\n"
    )
    take = min(limit, total - offset)
    while True:
        end = offset + take
        answer = Answer(
            exit=EXIT_OK,
            report=report,
            warnings=warnings,
            result={
                "answers": [
                    {
                        "answer": entry.answer,
                        "theme": entry.theme,
                        "written": entry.written,
                        "clue": entry.clue,
                        "rating": entry.rating,
                    }
                    for entry in bank.entries[offset:end]
                ],
                "themes": themes,
                "bank_errors": [],
                "offset": offset,
                "total_answers": total,
                "next_offset": end,
                "has_more": end < total,
            },
        )
        try:
            answer.render("bank-answers")
        except cwa_envelope.ReplyTooLargeError as exc:
            if take <= 1:  # pragma: no cover - single answer + bounded themes << 1 MiB
                raise cwa_errors.RequestError(str(exc)) from exc
            take = max(1, take // 2)
        else:
            return answer


def bank_answers(request: cwa_request.Request) -> Answer:
    """Paginated answers and themes of the chosen banks, merged as `fill` merges them."""
    folder = cwa_paths.project_folder(required(request.folder, "folder"))
    paths = [
        cwa_paths.read_path(folder, bank) for bank in required(request.banks, "banks")
    ]
    try:
        merged = cw_bank_merge.load_banks(paths)
    except cw_bank.BankError as exc:
        reason = cwa_envelope.bounded_reason(str(exc))
        return Answer(
            exit=EXIT_REFUSED,
            report=f"{reason}\n",
            result={
                "answers": [],
                "themes": {},
                "bank_errors": [reason],
                "offset": 0,
                "total_answers": 0,
                "next_offset": 0,
                "has_more": False,
            },
        )
    offset = 0 if request.offset is None else request.offset
    total = len(merged.bank.entries)
    if offset > total:
        raise cwa_errors.RequestError(
            f"offset {offset} is past the end of the merged bank ({total} answers)"
        )
    limit = (
        DEFAULT_BANK_ANSWERS_LIMIT
        if request.limit is None
        else min(request.limit, MAX_BANK_ANSWERS_LIMIT)
    )
    return _bounded_bank_answers(merged.bank, len(paths), offset, limit)


#: Re-exported for callers referencing `mask_agrees_with_round` here.
mask_agrees_with_round = cwa_file_actions.mask_agrees_with_round


def command_line(request: cwa_request.Request) -> Answer:
    """The CLI argv and terminal line for `mode` (`fill`, `fill-again`, `gaps`, `shade`, `preview`)."""
    folder = cwa_paths.project_folder(required(request.folder, "folder"))
    session = required(request.session, "session")
    mode = "fill" if request.mode is None else request.mode
    if mode in ("fill", "fill-again"):
        if (
            mode == "fill-again"
            and request.source_round is None
            and request.source_path is None
        ):
            return _refused("fill-again requires source_round or source_path")
        refused = mask_refusal(session)
        if refused is not None:
            return refused
        next_num = cwa_session.next_round(folder)
        if next_num >= cwa_session.ROUND_LIMIT:
            raise cwa_errors.RequestError(
                f"the folder already holds round {cwa_session.ROUND_LIMIT - 1}"
            )
        next_dir = cwa_session.round_dir(folder, next_num)
        argv = cwa_argv.fill_argv(
            session,
            folder,
            source_round=request.source_round,
            source_path=request.source_path,
            out=next_dir / cwa_argv.GRID_FILE,
            preview=next_dir / cwa_argv.PREVIEW_FILE,
        )
        shown_dir = cwa_paths.shown_path(folder, next_dir)
        text = f"mkdir -p {shlex.quote(shown_dir)} && {cwa_argv.terminal_line(argv)}"
        return Answer(
            exit=EXIT_OK, report=f"{text}\n", result={"argv": argv, "text": text}
        )
    if mode not in ("gaps", "shade", "preview"):
        raise cwa_errors.RequestError(
            f"unknown command-line mode {mode!r}; expected fill, fill-again, gaps, shade, or preview"
        )
    round_number = required(request.round_number, "round")
    round_dir = cwa_session.round_source(folder, round_number)
    warnings: tuple[str, ...] = ()
    if mode == "gaps":
        refused = mask_refusal(session)
        if refused is not None:
            return refused
        use_mask, warning = mask_agrees_with_round(folder, session, round_number)
        warnings = (warning,) if warning is not None else ()
        argv = cwa_argv.gaps_argv(
            session,
            folder,
            round_number=round_number,
            out=round_dir / "gaps.svg",
            use_mask=use_mask,
        )
    elif mode == "shade":
        argv = cwa_argv.shade_argv(
            session, folder, round_number=round_number, out=round_dir / "shade.svg"
        )
    else:
        argv = cwa_argv.preview_argv(
            session,
            folder,
            round_number=round_number,
            out=round_dir / cwa_argv.PREVIEW_FILE,
        )
    text = cwa_argv.terminal_line(argv)
    return Answer(
        exit=EXIT_OK,
        report=f"{text}\n",
        warnings=warnings,
        result={"argv": argv, "text": text},
    )
