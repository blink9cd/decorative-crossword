"""cwa_cli_run: one crossword command run in-process, its two streams captured.

The run actions do not start the crossword as a child: they parse the argv with
the crossword's own parser (`build_parser` in its entry point, imported from the
file beside `src/`) and call the subcommand's own handler, in the project
folder, with stdout and stderr captured. So a reply's report is the bytes a
terminal run of the same argv prints, and its defaults are the CLI's own.

The working directory is the project folder for the length of the run, because
the argv's paths are written as a terminal opened there reads them.
"""

from __future__ import annotations

import argparse
import contextlib
import importlib.util
import io
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from types import ModuleType

import cwa_argv
import stdio_utf8

#: A subcommand's handler: a parsed namespace in, its exit code out.
Runner = Callable[[argparse.Namespace], int]

#: The module name the crossword's entry point is imported under.
_CLI_MODULE = "decorative_crossword"

#: The exit code for a SystemExit that carries a message instead of a number,
#: as the interpreter would exit (argparse itself always gives a number).
_MESSAGE_EXIT = 1


@dataclass(frozen=True)
class Captured:
    """One run: its exit code, and everything it printed to each stream."""

    exit: int
    stdout: str
    stderr: str


def cli_module() -> ModuleType:
    """The crossword's entry point as a module, imported from its file once."""
    loaded = sys.modules.get(_CLI_MODULE)
    if loaded is not None:
        return loaded
    spec = importlib.util.spec_from_file_location(_CLI_MODULE, cwa_argv.cli_script())
    if (
        spec is None or spec.loader is None
    ):  # pragma: no cover - a .py file always has one
        raise ImportError(f"cannot import {cwa_argv.cli_script()}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[_CLI_MODULE] = module
    spec.loader.exec_module(module)
    return module


def _parser() -> argparse.ArgumentParser:
    """The crossword's own argument parser."""
    build: Callable[[], argparse.ArgumentParser] = cli_module().build_parser
    return build()


def tool_name() -> str:
    """The name the crossword's diagnostics begin with, from its parser's defaults."""
    return str(_parser().get_default("tool"))


def run_captured(folder: Path, argv: Sequence[str], runner: Runner) -> Captured:
    """Parse `argv` with the CLI's parser and run `runner` on it, in `folder`.

    A command line the parser refuses ends in SystemExit, as it does in a
    terminal; that is captured as the run's exit code, with the parser's message.
    """
    # The policy the crossword's own `main` applies before it parses: the run's
    # output is captured here, but anything the process prints after it, the
    # reply included, must still leave as UTF-8 however the stream is piped.
    stdio_utf8.force_utf8_streams(sys.stdout, sys.stderr)
    out, err = io.StringIO(), io.StringIO()
    with (
        contextlib.chdir(folder),
        contextlib.redirect_stdout(out),
        contextlib.redirect_stderr(err),
    ):
        try:
            code = runner(_parser().parse_args(list(argv)))
        except SystemExit as exc:
            code = exc.code if isinstance(exc.code, int) else _MESSAGE_EXIT
    return Captured(exit=code, stdout=out.getvalue(), stderr=err.getvalue())


def split_warnings(stderr: str) -> tuple[tuple[str, ...], str]:
    """The run's warning lines, and the rest of its stderr as written.

    A warning is a line the crossword begins `<tool>: warning: `, as it warns
    about a stray letter; every other line, kept with its newline, is what a
    refusal said.
    """
    prefix = f"{tool_name()}: warning: "
    lines = stderr.splitlines(keepends=True)
    warnings = tuple(line.rstrip("\n") for line in lines if line.startswith(prefix))
    rest = "".join(line for line in lines if not line.startswith(prefix))
    return warnings, rest
