"""cwa_argv: the exact command lines a session asks for.

`fill_argv` is the one builder of the `fill` line; `gaps_argv`, `shade_argv`,
and `preview_argv` build the lines that read a round. The run actions pass each
to the crossword's own parser, and `command-line` shows the `fill` one, so
`command.txt` and the page's Copy command are the line that ran, not a
description of it.

Each argv starts at the subcommand, as the crossword's `main(argv)` takes it.
Paths in it are written as a terminal opened in the project folder reads them
(`cwa_paths.shown_path`), so it runs with the project folder as the working
directory, and keeps running after the folder moves.

A setting that is null, false, or an empty list passes no option at all, so the
CLI's own default applies, exactly as it would on a hand-typed line. A value
that begins with `-` is passed as `--option=value`, so the parser cannot read
it as an option of its own.
"""

from __future__ import annotations

import shlex
import sys
from collections.abc import Mapping
from pathlib import Path
from types import MappingProxyType

import cw_config
import cw_feature
import cwa_errors
import cwa_paths
import cwa_schema
import cwa_session

#: The grid file a round holds, the one `--out` writes and `--source` reads.
GRID_FILE = "grid_source.json"

#: The SVG a round holds, the one `--preview` writes.
PREVIEW_FILE = "preview.svg"

#: The crossword's entry point, beside its `src/`.
CLI_SCRIPT = "decorative_crossword.py"

#: Each session `fill` key, and the `fill` option it becomes.
FILL_OPTIONS: Mapping[str, str] = MappingProxyType(
    {
        "seed": "--seed",
        "rows": "--rows",
        "cols": "--cols",
        "min_blocked": "--min-blocked",
        "max_blocked": "--max-blocked",
        "min_themes": "--min-themes",
        "min_entries_per_theme": "--min-entries-per-theme",
        "time_budget": "--time-budget",
        "max_steps": "--max-steps",
        "max_two_letter": "--max-two-letter",
        "look_ahead": "--look-ahead",
        "prefer": "--prefer",
        "prefer_symmetry": "--prefer-symmetry",
        "island_letters": "--island-letters",
        "phrases": "--phrases",
        "excluded_terms": "--excluded-terms",
        "absorb_entries": "--absorb-entries",
        "empty_blocks": "--empty-blocks",
    }
)

#: Each session `gaps` key, and the `gaps` option it becomes.
GAPS_OPTIONS: Mapping[str, str] = MappingProxyType(
    {
        "words": "--words",
        "phrases": "--phrases",
        "include_absorbing": "--include-absorbing",
        "top": "--top",
        "cell": "--cell",
        "empty_blocks": "--empty-blocks",
    }
)

#: Each session `shade` key, and the `shade` option it becomes.
SHADE_OPTIONS: Mapping[str, str] = MappingProxyType(
    {
        "words": "--words",
        "word": "--word",
        "exclude_grid_answers": "--exclude-grid-answers",
        "min_length": "--min-length",
        "top": "--top",
        "cell": "--cell",
        "empty_blocks": "--empty-blocks",
    }
)

#: Each session `preview` key, and the `preview` option it becomes.
PREVIEW_OPTIONS: Mapping[str, str] = MappingProxyType(
    {"cell": "--cell", "empty_blocks": "--empty-blocks", "features": "--feature"}
)

#: The setting kinds whose values are paths, shown relative to the project folder.
_PATH_KINDS = frozenset({"path?", "paths"})


def cli_script() -> Path:
    """The crossword's entry point, found beside the `src/` its modules were imported from."""
    return Path(cw_config.__file__).resolve().parent.parent / CLI_SCRIPT


def terminal_line(argv: list[str]) -> str:
    """`argv` behind the interpreter running this backend and the crossword's entry point.

    Both are absolute, so the line runs from a terminal opened in the project
    folder; `command.txt` holds exactly this line.
    """
    return shlex.join([sys.executable, str(cli_script()), *argv])


def _option(flag: str, value: str) -> list[str]:
    """`flag` with `value`, joined by `=` when the value would read as an option."""
    return [f"{flag}={value}"] if value.startswith("-") else [flag, value]


def _setting(folder: Path, flag: str, kind: str, value: cwa_schema.Value) -> list[str]:
    """The argv one setting contributes: nothing when unset, a bare flag when true."""
    if value is None or value is False:
        return []
    if value is True:
        return [flag]
    items = value if isinstance(value, tuple) else (value,)
    shown = (
        cwa_paths.shown_path(folder, str(item)) if kind in _PATH_KINDS else str(item)
        for item in items
    )
    return [token for item in shown for token in _option(flag, item)]


def _feature(pin: cwa_schema.Pin) -> str:
    """A pin as the CLI's `--feature` value: `ANSWER`, or `ANSWER@ROW,COL,DIR`."""
    if pin.direction is None:
        return pin.answer
    return f"{pin.answer}{cw_feature.ANCHOR_MARK}{pin.row},{pin.col},{pin.direction}"


def _grid_of(folder: Path, number: int) -> Path:
    """Round `number`'s grid file, confined inside `folder`."""
    grid = cwa_session.round_source(folder, number) / GRID_FILE
    cwa_paths.inside(folder, grid)
    return grid


def fill_argv(
    session: cwa_schema.Session,
    folder: Path,
    *,
    source_round: int | None,
    source_path: str | None = None,
    out: Path,
    preview: Path,
) -> list[str]:
    """The `fill` argv `session` asks for, writing `out` and `preview`.

    `source_round` or `source_path`, when given, makes the run finish that
    grid (`--source`). The mask is passed as the folder's `shape.txt`, which
    holds the session's mask after a save whose mask had no problems
    (`cwa_session.save_session`); a caller refuses a session whose mask has
    problems before building its line.
    """
    if source_round is not None and source_path is not None:
        raise cwa_errors.RequestError(
            "fill accepts source_round or source_path, not both"
        )
    argv = ["fill"]
    for bank in session.banks:
        argv += _option("--bank", cwa_paths.shown_path(folder, bank))
    argv += _option("--out", cwa_paths.shown_path(folder, out))
    argv += _option("--preview", cwa_paths.shown_path(folder, preview))
    if session.mask:
        argv += _option("--mask", cwa_session.SHAPE_FILE)
    if source_round is not None:
        argv += _option("--source", _shown_grid(folder, source_round))
    elif source_path is not None:
        argv += _option("--source", cwa_paths.shown_path(folder, source_path))
    for pin in session.pins:
        argv += _option("--feature", _feature(pin))
    return argv + _section(folder, "fill", FILL_OPTIONS, session.fill)


def _section(
    folder: Path,
    name: str,
    options: Mapping[str, str],
    values: Mapping[str, cwa_schema.Value],
) -> list[str]:
    """The argv every setting of section `name` contributes, in `options`' order."""
    fields = cwa_schema.SECTIONS[name]
    return [
        token
        for key, flag in options.items()
        for token in _setting(folder, flag, fields[key].kind, values[key])
    ]


def _read_start(
    command: str, folder: Path, round_number: int, out: Path | None
) -> list[str]:
    """`command` reading round `round_number`'s grid, writing `out` when given."""
    argv = [command, *_option("--source", _shown_grid(folder, round_number))]
    if out is not None:
        argv += _option("--out", cwa_paths.shown_path(folder, out))
    return argv


def _shown_grid(folder: Path, number: int) -> str:
    """Round `number`'s grid file, as the command line names it."""
    return cwa_paths.shown_path(folder, _grid_of(folder, number))


def gaps_argv(
    session: cwa_schema.Session,
    folder: Path,
    *,
    round_number: int,
    out: Path,
    use_mask: bool = True,
) -> list[str]:
    """The `gaps` argv `session` asks for on round `round_number`, drawing `out`.

    Its vocabulary is the session's banks with any `gaps` word lists, and its
    mask the folder's `shape.txt`, when `use_mask` is true.
    """
    argv = _read_start("gaps", folder, round_number, out)
    for bank in session.banks:
        argv += _option("--bank", cwa_paths.shown_path(folder, bank))
    if use_mask and session.mask:
        argv += _option("--mask", cwa_session.SHAPE_FILE)
    return argv + _section(folder, "gaps", GAPS_OPTIONS, session.gaps)


def shade_argv(
    session: cwa_schema.Session, folder: Path, *, round_number: int, out: Path
) -> list[str]:
    """The `shade` argv `session` asks for on round `round_number`.

    One word is drawn into `out`; a ranked word list draws nothing, because the
    CLI refuses `--out` without `--word`.
    """
    drawn = out if session.shade["word"] is not None else None
    argv = _read_start("shade", folder, round_number, drawn)
    return argv + _section(folder, "shade", SHADE_OPTIONS, session.shade)


def preview_argv(
    session: cwa_schema.Session, folder: Path, *, round_number: int, out: Path
) -> list[str]:
    """The `preview` argv `session` asks for on round `round_number`, drawing `out`."""
    source = _grid_of(folder, round_number)
    return grid_preview_argv(session, folder, source=source, out=out)


def grid_preview_argv(
    session: cwa_schema.Session, folder: Path, *, source: Path, out: Path
) -> list[str]:
    """The `preview` argv `session` asks for on the grid file `source`, drawing `out`."""
    argv = ["preview", *_option("--source", cwa_paths.shown_path(folder, source))]
    argv += _option("--out", cwa_paths.shown_path(folder, out))
    return argv + _section(folder, "preview", PREVIEW_OPTIONS, session.preview)
