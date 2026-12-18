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
from typing import Protocol, cast

import cw_commands
import cw_config
import cw_gaps
import cw_gaps_command
import cw_grid_document
import cw_read_commands
import cw_search
import cw_shade
import cw_shade_report
import cwa_argv
import cwa_cli_run
import cwa_envelope
import cwa_errors
import cwa_paths
import cwa_project_actions
import cwa_request
import cwa_rounds
import cwa_run_results
import cwa_schema
import cwa_session

Answer = cwa_envelope.Answer

_required = cwa_project_actions.required

#: The exit code of a run that could not happen, as the crossword uses it.
EXIT_REFUSED = cwa_project_actions.EXIT_REFUSED

#: The file a round keeps its report in.
REPORT_FILE = "report.txt"

#: The file a round keeps its command line in.
COMMAND_FILE = "command.txt"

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
    return Answer(exit=captured.exit, report=said, result={}, warnings=warnings)


def _warnings(captured: cwa_cli_run.Captured) -> tuple[str, ...]:
    """Every stderr line of a run that happened: the crossword prints only warnings there."""
    return tuple(captured.stderr.splitlines())


def _folder_and_session(
    request: cwa_request.Request,
) -> tuple[Path, cwa_schema.Session]:
    """The request's project folder, resolved, and its session."""
    folder = cwa_paths.project_folder(_required(request.folder, "folder"))
    return folder, _required(request.session, "session")


def _saved(folder: Path, session: cwa_schema.Session) -> Answer | None:
    """Save `session` for a run that reads `shape.txt`; or the refusal of its mask.

    A mask with problems never reaches `shape.txt`, so the run would read
    another mask than the session's: it is refused, and nothing is written.
    """
    refused = cwa_project_actions.mask_refusal(session)
    if refused is None:
        cwa_session.save_session(folder, session)
    return refused


def _read_svg(path: Path) -> str | None:
    """The SVG a run drew, or None when it drew none."""
    return path.read_text(encoding="utf-8") if path.exists() else None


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
        svg = (draft / cwa_argv.PREVIEW_FILE).read_text(encoding="utf-8")
        result = cwa_run_results.fill_result(number, svg, *seen[0])
        # Last before the reply: a Stop between the rename and the printed reply
        # is the only window left, and the round it leaves is whole.
        cwa_rounds.publish(folder, draft, number)
    return Answer(
        exit=captured.exit,
        report=captured.stdout,
        result=result,
        warnings=_warnings(captured),
    )


def _read_round(
    folder: Path,
    session: cwa_schema.Session,
    number: int,
    build: _ReadArgv,
    runner: cwa_cli_run.Runner,
) -> tuple[cwa_cli_run.Captured, str | None]:
    """Run a read action on round `number` in a draft: its capture, and the SVG it drew."""
    with cwa_rounds.draft(folder) as draft:
        argv = build(session, folder, round_number=number, out=draft / _DRAWN)
        captured = cwa_cli_run.run_captured(folder, argv, runner)
        return captured, _read_svg(draft / _DRAWN)


def gaps(request: cwa_request.Request) -> Answer:
    """Run `gaps` on a round: every group of gaps it lists, and its picture."""
    folder, session = _folder_and_session(request)
    refused = _saved(folder, session)
    if refused is not None:
        return refused
    number = _required(request.round_number, "round")
    seen: list[tuple[cw_gaps.GapSearch, cw_config.GapsConfig]] = []
    captured, svg = _read_round(
        folder,
        session,
        number,
        cwa_argv.gaps_argv,
        lambda args: cw_gaps_command.run_gaps(
            args, observe=lambda search, config: seen.append((search, config))
        ),
    )
    if not seen:
        return _refusal(captured)
    return Answer(
        exit=captured.exit,
        report=captured.stdout,
        result={"svg": svg, "gaps": cwa_run_results.gap_groups(*seen[0])},
        warnings=_warnings(captured),
    )


def _found(
    folder: Path, number: int, settings: cwa_schema.Session
) -> list[dict[str, object]]:
    """What `shade` found on round `number`, from the crossword's own placement.

    One word is placed as the CLI places it (upper-cased); a list is searched
    and capped by `top`, as the report lists it.
    """
    grid = cwa_session.round_source(folder, number) / cwa_argv.GRID_FILE
    cwa_paths.inside(folder, grid)
    rows = cw_grid_document.load_document(grid).rows
    shade = settings.shade
    if shade["word"] is not None:
        placement = cw_shade.place_word(rows, str(shade["word"]).upper())
        return cwa_run_results.found_words([] if placement is None else [placement])
    words, _ = cw_shade.load_word_list(cwa_paths.read_path(folder, str(shade["words"])))
    result = cw_shade.search_hidden_words(
        rows,
        words,
        min_length=cast(int, shade["min_length"]),
        exclude_grid_answers=bool(shade["exclude_grid_answers"]),
    )
    shown = cw_shade_report.shown_candidates(result, cast(int, shade["top"]))
    return cwa_run_results.found_words(shown)


def shade(request: cwa_request.Request) -> Answer:
    """Run `shade` on a round: each word found with its cells, and one word's picture."""
    folder, session = _folder_and_session(request)
    number = _required(request.round_number, "round")
    captured, svg = _read_round(
        folder, session, number, cwa_argv.shade_argv, cw_read_commands.run_shade
    )
    if captured.exit == EXIT_REFUSED:
        return _refusal(captured)
    return Answer(
        exit=captured.exit,
        report=captured.stdout,
        result={"svg": svg, "found": _found(folder, number, session)},
        warnings=_warnings(captured),
    )


def preview(request: cwa_request.Request) -> Answer:
    """Run `preview` on a round: its picture, drawn with the session's settings."""
    folder, session = _folder_and_session(request)
    number = _required(request.round_number, "round")
    captured, svg = _read_round(
        folder, session, number, cwa_argv.preview_argv, cw_read_commands.run_preview
    )
    if captured.exit == EXIT_REFUSED:
        return _refusal(captured)
    return Answer(
        exit=captured.exit,
        report=captured.stdout,
        result={"svg": svg},
        warnings=_warnings(captured),
    )
