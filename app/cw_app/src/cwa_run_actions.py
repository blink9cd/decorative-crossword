"""cwa_run_actions: the four actions that run the crossword, `fill`, `gaps`, `shade`, `preview`.

Each builds its command line from the session (`cwa_argv`), runs it in-process
through the crossword's own parser and handler (`cwa_cli_run`), and answers:

- `exit` and `report` as a terminal run of that line gives them: the report is
  its stdout, or on a refusal (exit 2) what it said on stderr;
- `warnings`, the stray-letter warnings it printed;
- `result`, read from the objects the report was rendered from
  (`cwa_run_results`), and `{}` on a refusal.

`fill` alone makes a round: its files are written into a draft inside
`rounds/` and published whole as `rounds/NNN/` (`cwa_rounds`), with the report
as `report.txt` and the command line as `command.txt`. A refusal publishes
nothing. `gaps`, `shade`, and `preview` read a round and write nothing that
stays: each draws into a draft that is removed once its SVG is read.

`fill` and `gaps` read the mask from the folder's `shape.txt`, so they save
the session first (`session.json` and `shape.txt`), and refuse one whose mask
has problems before running, since `shape.txt` would not hold it.
"""

from __future__ import annotations

from pathlib import Path
from typing import Protocol

import cw_bank_merge
import cw_commands
import cw_config
import cw_excluded_terms
import cw_gaps
import cw_gaps_command
import cw_grid_document
import cw_read_commands
import cw_report_remedy
import cw_search
import cw_shade
import cw_source
import cwa_argv
import cwa_bank_actions
import cwa_cli_run
import cwa_envelope
import cwa_errors
import cwa_file_actions
import cwa_paths
import cwa_request
import cwa_rounds
import cwa_run_results
import cwa_schema
import cwa_session

Answer = cwa_envelope.Answer

_required = cwa_bank_actions.required

#: The exit code of a run that could not happen, as the crossword uses it.
EXIT_REFUSED = cwa_bank_actions.EXIT_REFUSED

#: The file a round keeps its report in.
REPORT_FILE = cwa_rounds.REPORT_FILE

#: The file a round keeps its command line in.
COMMAND_FILE = cwa_rounds.COMMAND_FILE

#: Re-exported for callers referencing `read_svg` from `cwa_run_actions`.
read_svg = cwa_file_actions.read_svg

#: The SVG a read action draws into its draft.
_DRAWN = "drawn.svg"


class _ReadArgv(Protocol):
    """Builds a read action's argv: the session, the folder, the round, the SVG to draw."""

    def __call__(
        self,
        session: cwa_schema.Session,
        folder: Path,
        *,
        round_number: int,
        out: Path,
    ) -> list[str]:
        """The argv."""


def _refusal(captured: cwa_cli_run.Captured) -> Answer:
    """A run the crossword refused: what it said as the report, its warnings apart."""
    warnings, said = cwa_cli_run.split_warnings(captured.stderr)
    report, report_warnings = cwa_envelope.bounded_report(said)
    return Answer(
        exit=captured.exit,
        report=report,
        result={},
        warnings=(*cwa_envelope.bounded_warnings(warnings), *report_warnings),
    )


def _warnings(captured: cwa_cli_run.Captured) -> tuple[str, ...]:
    """Bounded stderr warning lines of a run that happened."""
    return cwa_envelope.bounded_warnings(captured.stderr.splitlines())


def _folder_and_session(
    request: cwa_request.Request,
) -> tuple[Path, cwa_schema.Session]:
    """The request's project folder, resolved, and its session."""
    folder = cwa_paths.project_folder(_required(request.folder, "folder"))
    return folder, _required(request.session, "session")


def _mask_refusal(session: cwa_schema.Session) -> Answer | None:
    """Refusal for a session whose mask has problems, or None when valid."""
    problems = cwa_session.mask_problems(session.mask)
    if not problems:
        return None
    lines = "".join(
        f"mask line {p.line}: {p.reason}\n"
        if p.line is not None
        else f"mask: {p.reason}\n"
        for p in problems
    )
    return Answer(
        exit=EXIT_REFUSED,
        report=f"the mask has problems\n{lines}",
        result={},
    )


def _saved(folder: Path, session: cwa_schema.Session) -> Answer | None:
    """Save `session` for a run that reads `shape.txt`; or the refusal of its mask.

    A mask with problems never reaches `shape.txt`, so the run would read
    another mask than the session's: it is refused, and nothing is written.
    """
    refused = _mask_refusal(session)
    if refused is None:
        cwa_session.save_session(folder, session)
    return refused


def _save_drawn_svg(folder: Path, kind: str, draft_svg: Path) -> str | None:
    """Persist `draft_svg` inside `.reports/` when it exists; returns relative path or None."""
    if not draft_svg.is_file():
        return None
    try:
        text = draft_svg.read_text(encoding="utf-8")
    except OSError:
        return None
    return cwa_file_actions.persist_svg(folder, kind, text)


def _fill_remedies(
    folder: Path,
    session: cwa_schema.Session,
    source_round: int | None,
    source_path: str | None,
    outcome: cw_search.SearchOutcome,
    config: cw_config.FillConfig,
) -> tuple[list[str], tuple[str, ...]]:
    """GUI-worded remedies for a non-conforming `fill` outcome, plus any warning."""
    if outcome.conforming:
        return [], ()
    try:
        merged = cw_bank_merge.load_banks(
            [cwa_paths.read_path(folder, name) for name in session.banks]
        ).bank
        dropped: tuple[tuple[str, str], ...] = ()
        terms = None
        excluded = session.fill["excluded_terms"]
        if isinstance(excluded, str):
            loaded_terms = cw_excluded_terms.load_excluded_terms(
                cwa_paths.read_path(folder, excluded)
            )
            merged, dropped = cw_excluded_terms.screen_excluded(merged, loaded_terms)
            terms = loaded_terms
        src: Path | None = None
        if source_round is not None:
            src = cwa_session.round_source(folder, source_round) / cwa_argv.GRID_FILE
        elif source_path is not None:
            src = cwa_paths.read_path(folder, source_path)
        if src is not None:
            document = cw_grid_document.load_document(src)
            merged = cw_source.start_from(document, merged, dropped, terms).bank
        return cw_report_remedy.gui_remedy_lines(outcome, merged, config), ()
    except (OSError, ValueError) as exc:
        return [], (f"could not build remedy suggestions: {exc}",)


def _fit_answer(
    action: str,
    exit_code: int,
    report: str,
    result: dict[str, object],
    warnings: tuple[str, ...],
    *,
    svg_omitted: bool = False,
) -> Answer:
    """Verify `action`'s reply fits `MAX_REPLY_BYTES`, omitting inline SVG if needed."""
    if svg_omitted:
        result["svg_omitted"] = True
    bounded = cwa_envelope.bounded_warnings(warnings)
    answer = Answer(exit=exit_code, report=report, result=result, warnings=bounded)
    try:
        answer.render(action)
    except cwa_envelope.ReplyTooLargeError as exc:
        if result.get("svg") is None:
            raise cwa_errors.RequestError(str(exc)) from exc
        result["svg"] = None
        result["svg_omitted"] = True
        omitted_warnings = cwa_envelope.bounded_warnings(
            (cwa_envelope.SVG_OMITTED_WARNING, *bounded)
        )
        answer = Answer(
            exit=exit_code, report=report, result=result, warnings=omitted_warnings
        )
        try:
            answer.render(action)
        except cwa_envelope.ReplyTooLargeError as second_exc:
            raise cwa_errors.RequestError(str(second_exc)) from second_exc
    return answer


def fill(request: cwa_request.Request) -> Answer:
    """Run `fill` as the session asks, and publish its files as the next round."""
    folder, session = _folder_and_session(request)
    number = cwa_session.next_round(folder)
    if number >= cwa_session.ROUND_LIMIT:
        raise cwa_errors.RequestError(
            f"the folder already holds round {cwa_session.ROUND_LIMIT - 1}, the "
            f"last a {cwa_session.ROUND_DIGITS}-digit round name can hold: start "
            "a new project folder for more rounds"
        )
    refused = _saved(folder, session)
    if refused is not None:
        return refused
    shown_dir = cwa_session.round_dir(folder, number)
    command = cwa_argv.fill_argv(
        session,
        folder,
        source_round=request.source_round,
        source_path=request.source_path,
        out=shown_dir / cwa_argv.GRID_FILE,
        preview=shown_dir / cwa_argv.PREVIEW_FILE,
    )
    seen: list[tuple[cw_search.SearchOutcome, cw_config.FillConfig]] = []
    with cwa_rounds.draft(folder) as draft:
        # The run writes into the draft; command.txt names the round it becomes.
        # The report names neither, so the two lines print the same report.
        ran = cwa_argv.fill_argv(
            session,
            folder,
            source_round=request.source_round,
            source_path=request.source_path,
            out=draft / cwa_argv.GRID_FILE,
            preview=draft / cwa_argv.PREVIEW_FILE,
        )
        captured = cwa_cli_run.run_captured(
            folder,
            ran,
            lambda args: cw_commands.run_fill(
                args, observe=lambda outcome, config: seen.append((outcome, config))
            ),
        )
        if not seen:
            return _refusal(captured)
        text = cwa_argv.terminal_line(command)
        cwa_rounds.write_file(draft, REPORT_FILE, captured.stdout)
        cwa_rounds.write_file(draft, COMMAND_FILE, f"{text}\n")
        svg, svg_warnings = read_svg(draft / cwa_argv.PREVIEW_FILE)
        result = cwa_run_results.fill_result(number, svg, *seen[0])
        round_name = f"{cwa_session.ROUNDS_DIR}/{number:0{cwa_session.ROUND_DIGITS}d}"
        result["report_path"] = f"{round_name}/{REPORT_FILE}"
        result["svg_path"] = (
            f"{round_name}/{cwa_argv.PREVIEW_FILE}"
            if (draft / cwa_argv.PREVIEW_FILE).is_file()
            else None
        )
        remedies, remedy_warnings = _fill_remedies(
            folder, session, request.source_round, request.source_path, *seen[0]
        )
        result["remedies"] = remedies
        report, report_warnings = cwa_envelope.bounded_report(captured.stdout)
        result["report_truncated"] = bool(report_warnings)
        answer = _fit_answer(
            "fill",
            captured.exit,
            report,
            result,
            (*report_warnings, *svg_warnings, *remedy_warnings, *_warnings(captured)),
            svg_omitted=bool(svg_warnings),
        )
        # Last before the reply: a Stop between the rename and the printed reply
        # is the only window left, and the round it leaves is whole.
        cwa_rounds.publish(folder, draft, number)
    return answer


def _read_round(
    folder: Path,
    session: cwa_schema.Session,
    number: int,
    kind: str,
    build: _ReadArgv,
    runner: cwa_cli_run.Runner,
) -> tuple[cwa_cli_run.Captured, str | None, str | None, tuple[str, ...]]:
    """Run a read action on round `number` in a draft: capture, bounded SVG, svg_path, warnings."""
    with cwa_rounds.draft(folder) as draft:
        argv = build(session, folder, round_number=number, out=draft / _DRAWN)
        captured = cwa_cli_run.run_captured(folder, argv, runner)
        svg, svg_warnings = read_svg(draft / _DRAWN)
        svg_path = _save_drawn_svg(folder, kind, draft / _DRAWN)
        return captured, svg, svg_path, svg_warnings


def gaps(request: cwa_request.Request) -> Answer:
    """Run `gaps` on a round: every group of gaps it lists, and its picture."""
    folder, session = _folder_and_session(request)
    refused = _mask_refusal(session)
    if refused is not None:
        return refused
    number = _required(request.round_number, "round")
    use_mask, mask_warning = cwa_file_actions.mask_agrees_with_round(
        folder, session, number
    )
    cwa_session.save_session(folder, session)
    seen: list[tuple[cw_gaps.GapSearch, cw_config.GapsConfig]] = []
    captured, svg, svg_path, svg_warnings = _read_round(
        folder,
        session,
        number,
        "gaps",
        lambda s, f, *, round_number, out: cwa_argv.gaps_argv(
            s, f, round_number=round_number, out=out, use_mask=use_mask
        ),
        lambda args: cw_gaps_command.run_gaps(
            args, observe=lambda search, config: seen.append((search, config))
        ),
    )
    if not seen:
        return _refusal(captured)
    report_path = cwa_file_actions.persist_report(folder, "gaps", captured.stdout)
    report, report_warnings = cwa_envelope.bounded_report(captured.stdout)
    extra_warnings = (mask_warning,) if mask_warning is not None else ()
    return _fit_answer(
        "gaps",
        captured.exit,
        report,
        {
            "svg": svg,
            "svg_path": svg_path,
            "report_path": report_path,
            "report_truncated": bool(report_warnings),
            "gaps": cwa_run_results.gap_groups(*seen[0]),
        },
        (*extra_warnings, *report_warnings, *svg_warnings, *_warnings(captured)),
        svg_omitted=bool(svg_warnings),
    )


def shade(request: cwa_request.Request) -> Answer:
    """Run `shade` on a round: each word found with its cells, and one word's picture."""
    folder, session = _folder_and_session(request)
    number = _required(request.round_number, "round")
    seen: list[tuple[cw_shade.Placement, ...]] = []
    captured, svg, svg_path, svg_warnings = _read_round(
        folder,
        session,
        number,
        "shade",
        cwa_argv.shade_argv,
        lambda args: cw_read_commands.run_shade(
            args, observe=lambda placements: seen.append(placements)
        ),
    )
    if not seen:
        return _refusal(captured)
    found, found_warnings = cwa_envelope.bounded_found(
        cwa_run_results.found_words(seen[0])
    )
    report_path = cwa_file_actions.persist_report(folder, "shade", captured.stdout)
    report, report_warnings = cwa_envelope.bounded_report(captured.stdout)
    return _fit_answer(
        "shade",
        captured.exit,
        report,
        {
            "svg": svg,
            "svg_path": svg_path,
            "report_path": report_path,
            "report_truncated": bool(report_warnings),
            "found": found,
        },
        (*report_warnings, *found_warnings, *svg_warnings, *_warnings(captured)),
        svg_omitted=bool(svg_warnings),
    )


def preview(request: cwa_request.Request) -> Answer:
    """Run `preview` on a round: its picture, drawn with the session's settings."""
    folder, session = _folder_and_session(request)
    number = _required(request.round_number, "round")
    captured, svg, svg_path, svg_warnings = _read_round(
        folder,
        session,
        number,
        "preview",
        cwa_argv.preview_argv,
        cw_read_commands.run_preview,
    )
    if captured.exit == EXIT_REFUSED:
        return _refusal(captured)
    report_path = cwa_file_actions.persist_report(folder, "preview", captured.stdout)
    report, report_warnings = cwa_envelope.bounded_report(captured.stdout)
    return _fit_answer(
        "preview",
        captured.exit,
        report,
        {
            "svg": svg,
            "svg_path": svg_path,
            "report_path": report_path,
            "report_truncated": bool(report_warnings),
        },
        (*report_warnings, *svg_warnings, *_warnings(captured)),
        svg_omitted=bool(svg_warnings),
    )
