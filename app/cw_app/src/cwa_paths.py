"""cwa_paths: where the backend may write, and how a path is shown on a command line.

Every write lands inside the project folder the request names, and the check is
made on the resolved path: a `..` part, an absolute path elsewhere, and a link
that points out of the folder all resolve outside it and are refused alike.
Word lists, phrase lists, and external banks may live anywhere; they are only
read. Banks inside the project folder may also be edited in place.
"""

from __future__ import annotations

from pathlib import Path

import cwa_errors


def project_folder(folder: Path) -> Path:
    """`folder` resolved, or RequestError when it is not an existing directory."""
    try:
        is_directory = folder.is_dir()
        if not is_directory:
            raise cwa_errors.RequestError(f"there is no folder at {folder}")
        return folder.resolve()
    except OSError as exc:
        raise cwa_errors.RequestError(
            f"could not resolve the folder {folder}: {exc}"
        ) from exc


def inside(folder: Path, candidate: Path) -> Path:
    """`candidate` resolved, or RequestError when it resolves outside `folder`.

    A relative `candidate` is read against `folder`. Both sides are resolved
    first, so a link is judged by where it leads, never by its name.
    """
    try:
        root = folder.resolve()
        resolved = (root / candidate).resolve()
    except OSError as exc:
        raise cwa_errors.RequestError(
            f"could not resolve {candidate} inside {folder}: {exc}"
        ) from exc
    if resolved != root and root not in resolved.parents:
        raise cwa_errors.RequestError(
            f"{candidate} resolves outside the project folder {root}, "
            "and the app writes only inside it"
        )
    return resolved


def read_path(folder: Path, text: str) -> Path:
    """The input file `text` names: relative to `folder`, or absolute as written."""
    return folder / text


def shown_path(folder: Path, path: str | Path) -> str:
    """`path` as a terminal opened in `folder` reads it.

    A relative path is already that, and stays as written. An absolute one
    that resolves inside `folder` becomes relative to it, so the line keeps working when the
    folder moves; one outside stays absolute.
    """
    given = Path(path)
    if not given.is_absolute():
        return given.as_posix()
    # Both resolved, so a path reaching the folder through a link still reads
    # as inside it. Only the comparison resolves: a path outside is shown as given.
    try:
        return given.resolve().relative_to(folder.resolve()).as_posix()
    except ValueError:
        return str(given)
