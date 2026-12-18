#!/usr/bin/env python3
"""The decorative crossword's Dock app: check its manifest, and install or remove it.

The entry point of the app's folder, and all of its code: building, signing, installing,
and removing the app are ``page_app_kit``'s, and what the app shows and runs is the
manifest beside this file (``decorative-crossword.page-app.json``): the page under
``web/``, the two drawings under ``icon/``, and the backend ``cw_app/cw_app.py`` each
action runs. Importing it puts the kit on ``sys.path`` from one fixed place, the
``page_app_kit/`` folder directly under the project root, derived from this file's own
location, so the app keeps working wherever the project is moved; the kit puts its own
sibling libraries on ``sys.path`` in turn, from the same root.

Entry point assumptions: run as a script by Python 3.12 or later, with the project's
folder layout intact; ``app.md`` beside it covers installing and using the app.
"""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Final, NoReturn

#: The shared library the entry runs: the kit that builds and installs page apps.
_KIT: Final = "page_app_kit"
#: The exit code when the entry could not run at all, the kit's own refusal code.
EXIT_COULD_NOT_RUN: Final = 2


def _stop(message: str) -> NoReturn:
    """Print *message* as one stderr line naming this file, and exit could-not-run."""
    print(f"{Path(__file__).name}: {message}", file=sys.stderr)
    raise SystemExit(EXIT_COULD_NOT_RUN)


def find_library(start: Path, name: str) -> Path:
    """The folder holding the shared library *name*: directly under the project root.

    *start* is a file in the root's ``app/`` folder, so the root is its grandparent, and
    each library sits there in a folder of its own name. Deliberately one fixed place and
    not a search of the ancestors: with the folder missing, a search would reach past the
    clone and run whatever same-named folder it found above it. Exits 2 with one stderr
    line naming it when the folder holds no such module: the app cannot be checked or
    installed without the kit.
    """
    folder = start.parents[1] / name
    if not (folder / f"{name}.py").is_file():
        _stop(f"no {name} library at {folder}")
    return folder


def require_found(module_file: str | None, folder: Path, name: str) -> None:
    """Exit 2 unless the module *name* was loaded from *folder*, where the search found it.

    The kit joins the end of ``sys.path``, so the standard library stays ahead of the
    kit's folder, but a same-named module earlier on the path would then load in its
    place. This makes that a refusal instead of a run of the wrong code.
    """
    if module_file is None or Path(module_file).resolve().parent != folder.resolve():
        _stop(f"another {name} earlier on sys.path shadows the one at {folder}")


#: The kit's folder, directly under the project root.
_KIT_DIR: Final = find_library(Path(__file__).resolve(), _KIT)
sys.path.append(str(_KIT_DIR))

import page_app_kit  # noqa: E402 - import follows the sys.path bootstrap above

require_found(page_app_kit.__file__, _KIT_DIR, _KIT)

#: The app's manifest: its name, icons, web root, and the actions the page may ask for.
MANIFEST: Final = Path(__file__).resolve().parent / "decorative-crossword.page-app.json"

if __name__ == "__main__":  # pragma: no cover - the script's direct entry point
    sys.exit(page_app_kit.main(sys.argv[1:], manifest=MANIFEST, entry=Path(__file__)))
