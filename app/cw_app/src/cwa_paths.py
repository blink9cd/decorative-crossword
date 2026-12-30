"""cwa_paths: where the backend may write, and how a path is shown on a command line.

Every write lands inside the project folder the request names, and the check is
made on the resolved path: a `..` part, an absolute path elsewhere, and a link
that points out of the folder all resolve outside it and are refused alike.
Word lists, phrase lists, and external banks may live anywhere; they are only
read. Banks inside the project folder may also be edited in place.
"""

from __future__ import annotations

import errno
import os
import stat
from pathlib import Path

import cwa_errors

#: Windows `FILE_ATTRIBUTE_REPARSE_POINT` bit, matching `atomic_write`.
REPARSE_POINT = 0x400

#: `O_NOFOLLOW` where the platform provides it; 0 on Windows.
_O_NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)

#: Errno values indicating `O_NOFOLLOW` refused a symbolic link at the last component.
_LINK_ERRNOS = frozenset(
    {errno.ELOOP, errno.EMLINK, getattr(errno, "EFTYPE", errno.ELOOP)}
)

#: Per-read chunk size so small files never allocate a huge buffer up front.
_READ_CHUNK_BYTES = 64 * 1024


def read_flags() -> int:
    """Open flags for reading a regular file: non-blocking, no ctty, binary, no-follow."""
    return (
        os.O_RDONLY
        | getattr(os, "O_NONBLOCK", 0)
        | getattr(os, "O_NOCTTY", 0)
        | getattr(os, "O_BINARY", 0)
        | _O_NOFOLLOW
    )


def append_flags() -> int:
    """Open flags for appending to a regular file: non-blocking, no ctty, binary, no-follow."""
    return (
        os.O_WRONLY
        | os.O_APPEND
        | getattr(os, "O_NONBLOCK", 0)
        | getattr(os, "O_NOCTTY", 0)
        | getattr(os, "O_BINARY", 0)
        | _O_NOFOLLOW
    )


def is_reparse_or_link(status: os.stat_result) -> bool:
    """Whether `status` (from `lstat`) names a symbolic link or Windows reparse point."""
    return stat.S_ISLNK(status.st_mode) or bool(
        getattr(status, "st_file_attributes", 0) & REPARSE_POINT
    )


def is_link(path: Path) -> bool:
    """Whether `path` is a symbolic link or Windows reparse point (`False` if absent)."""
    try:
        return is_reparse_or_link(path.lstat())
    except (FileNotFoundError, NotADirectoryError):
        return False


def has_link_component(folder: Path, candidate: Path) -> bool:
    """Whether any component from `folder` down to `candidate` is a link."""
    raw = candidate if candidate.is_absolute() else folder / candidate
    try:
        rel = raw.relative_to(folder)
    except ValueError:
        if is_link(raw):
            return True
        for node in raw.parents:
            if not is_link(node):
                continue
            try:
                resolved = node.resolve()
            except OSError:
                return True
            if resolved == folder or folder in resolved.parents:
                return True
        return False
    current = folder
    for part in rel.parts:
        current = current / part
        if is_link(current):
            return True
    return False


def read_at_most(descriptor: int, limit: int) -> bytes:
    """Read up to `limit` bytes from `descriptor` in bounded chunks."""
    chunks: list[bytes] = []
    remaining = limit
    while remaining > 0:
        chunk = os.read(descriptor, min(remaining, _READ_CHUNK_BYTES))
        if not chunk:
            break
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


def open_verified(path: Path, flags: int) -> tuple[int, os.stat_result]:
    """Open `path` with `flags` after lstat/fstat link, reparse, type, and identity checks."""
    checked = path.lstat()
    if is_reparse_or_link(checked):
        raise cwa_errors.RequestError(f"{path} is a symbolic link or reparse point")
    if not stat.S_ISREG(checked.st_mode):
        raise cwa_errors.RequestError(f"{path} is not a regular file")
    try:
        descriptor = os.open(path, flags)
    except OSError as exc:
        if _O_NOFOLLOW and exc.errno in _LINK_ERRNOS:
            raise cwa_errors.RequestError(
                f"{path} is a symbolic link, or its path loops"
            ) from exc
        raise
    try:
        opened = os.fstat(descriptor)
        if not _O_NOFOLLOW and not (checked.st_ino and opened.st_ino):
            raise cwa_errors.RequestError(
                f"{path} cannot be checked against a swap on this volume"
            )
        if (opened.st_dev, opened.st_ino) != (checked.st_dev, checked.st_ino):
            raise cwa_errors.RequestError(
                f"{path} was replaced between its check and its open"
            )
        if not stat.S_ISREG(opened.st_mode):
            raise cwa_errors.RequestError(f"{path} is not a regular file")
    except BaseException:
        os.close(descriptor)
        raise
    return descriptor, opened


def read_verified_bytes(path: Path, max_bytes: int) -> tuple[bytes, int]:
    """Open `path` safely and read at most `max_bytes + 1` raw bytes; returns `(bytes, st_size)`."""
    descriptor, opened = open_verified(path, read_flags())
    try:
        if opened.st_size > max_bytes:
            return b"", opened.st_size
        return read_at_most(descriptor, max_bytes + 1), opened.st_size
    finally:
        os.close(descriptor)


def is_dir_checked(path: Path, label: str) -> bool:
    """Whether `path` is a directory, raising `RequestError` on `OSError`."""
    try:
        return path.is_dir()
    except OSError as exc:
        raise cwa_errors.RequestError(f"could not inspect {label}: {exc}") from exc


def is_file_checked(path: Path, label: str) -> bool:
    """Whether `path` is a regular file, raising `RequestError` on `OSError`."""
    try:
        return path.is_file()
    except OSError as exc:
        raise cwa_errors.RequestError(f"could not inspect {label}: {exc}") from exc


def exists_or_link_checked(path: Path, label: str) -> bool:
    """Whether `path` exists or is a symbolic link, raising `RequestError` on `OSError`."""
    try:
        return path.exists() or path.is_symlink()
    except OSError as exc:
        raise cwa_errors.RequestError(f"could not inspect {label}: {exc}") from exc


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
