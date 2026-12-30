#!/usr/bin/env python3
"""cw_app: the decorative crossword's JSON backend, one action per process.

The Dock app's shell runs `cw_app.py --action NAME --request PATH` once per
action. It reads the one JSON request in PATH, prints exactly one JSON envelope
to stdout, and exits 0 whenever it answered; the crossword's own exit code
travels inside the envelope. It exits 2, with one stderr line and nothing on
stdout, only when it could not answer: an unreadable or malformed request, or
an action it has no handler for.

The crossword itself is imported, not run as a child: its modules live in the
`src/` at this repository's root, two folders above this file's folder, beside
the entry point, so the tool keeps working wherever the repository is moved.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

#: The crossword's entry point, whose folder holds the `src/` this backend imports.
_ENTRY_POINT = "decorative_crossword.py"


def find_project(start: Path) -> Path:
    """The root, three levels above `start` (two folders above `app/cw_app/`).

    That folder must hold the crossword's entry point. Only that one folder is
    looked at, never the folders above it, so a crossword planted above the
    repository is never imported. Raises SystemExit naming the file when the
    root lacks it: the backend cannot run without the crossword it drives.
    """
    folder = start.parents[2]
    if not (folder / _ENTRY_POINT).is_file():
        raise SystemExit(f"{Path(__file__).name}: no {_ENTRY_POINT} at {folder}")
    return folder


#: The decorative_crossword project this backend belongs to.
PROJECT = find_project(Path(__file__).resolve())

# Its own src/ first, then the crossword's: both are imported by bare name.
sys.path[:0] = [str(Path(__file__).resolve().parent / "src"), str(PROJECT / "src")]

# The shared UTF-8 stdio policy library, at one fixed place, as the crossword's entry
# point puts it: the stdio_utf8/ folder beside that entry point, at the project root.
# Appended, so it can shadow neither src/ nor the standard library. Not a search of the
# parent directories: with this folder missing, a search would reach past the clone and
# import whatever folder of that name it found above it; a fixed path fails at the import.
sys.path.append(str(PROJECT / "stdio_utf8"))

import cw_text  # noqa: E402 - import follows the sys.path bootstrap above
import cwa_dispatch  # noqa: E402 - same bootstrap
import cwa_paths  # noqa: E402 - same bootstrap
import cwa_request  # noqa: E402 - same bootstrap
import stdio_utf8  # noqa: E402 - same bootstrap

#: How diagnostics name this tool on stderr; taken from the file so a rename carries it.
_TOOL_NAME = Path(__file__).name

_EPILOG = """\
Prerequisites: Python 3.12 or later, and this file at app/cw_app/ in the repository
(it imports the crossword's src/ from the project root, two folders above this
file's folder, which must hold decorative_crossword.py). Every write lands inside
the project folder the request names. Exit 0: one JSON envelope on stdout. Exit 2: the request could not be
answered, with one line on stderr."""


def build_parser() -> argparse.ArgumentParser:
    """The two named options: the action, and the request file it reads."""
    parser = argparse.ArgumentParser(
        description="Answer one Dock app action with one JSON envelope on stdout.",
        epilog=_EPILOG,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument(
        "--action",
        required=True,
        choices=cwa_dispatch.ACTION_NAMES,
        help="The action to answer.",
    )
    parser.add_argument(
        "--request", required=True, type=Path, help="The JSON request file to read."
    )
    return parser


def read_request_file(path: Path) -> bytes:
    """The request file's bytes, at most one past the cap, or RequestError.

    Uses `cwa_paths.read_verified_bytes` (lstat reparse/link check, non-blocking
    no-follow open, fstat `(st_dev, st_ino)` and `S_ISREG` verification, and
    bounded read up to `MAX_REQUEST_BYTES + 1`).
    """
    try:
        data, st_size = cwa_paths.read_verified_bytes(
            path, cwa_request.MAX_REQUEST_BYTES
        )
    except OSError as exc:
        raise cwa_request.RequestError(
            f"could not read the request {path}: {exc}"
        ) from exc
    if st_size > cwa_request.MAX_REQUEST_BYTES:
        raise cwa_request.RequestError(
            f"the request is over {cwa_request.MAX_REQUEST_BYTES} bytes"
        )
    return data


def main(argv: list[str] | None = None) -> int:
    """Answer one action. Returns 0 when answered, 2 when it could not be."""
    # First, before anything is printed: a report carries the bank's accented
    # text, and a piped stream would otherwise take the locale's code page.
    stdio_utf8.force_utf8_streams(sys.stdout, sys.stderr)
    args = build_parser().parse_args(argv)
    try:
        cwa_dispatch.handler_for(args.action)
        request = cwa_request.parse_request(
            args.action, read_request_file(args.request)
        )
    except cwa_request.RequestError as exc:
        print(f"{_TOOL_NAME}: {cw_text.visible(str(exc))}", file=sys.stderr)
        return 2
    print(cwa_dispatch.answer(request))
    return 0


if __name__ == "__main__":  # pragma: no cover - CLI entry point
    sys.exit(main())
