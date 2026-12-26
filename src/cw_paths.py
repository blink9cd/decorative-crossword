"""cw_paths: decides which output paths a run may write to.

Every subcommand that writes a file (`fill`'s `--out` and `--preview`, and the
`--out` render of `preview`, `shade` and `gaps`) hands its output flags and its
input flags to `refuse_unusable_outputs` before it searches anything, and before
it reads any input but the `--mask` picture `gaps` loads first. A refusal there
is exit 2, for two kinds of fault:

- **An output no file can be written at**: a directory, or a path whose
  directory does not exist. Left to the write, either would fail only once the
  rest of the run was spent: after `fill`'s search, after `gaps` printed its
  report, and after `fill` had written its grid beside a `--preview` that could
  not be written.
- **An output naming a file the run touches**: an input it reads, or the file
  another of its outputs writes. Left alone, the write would replace a bank, a
  grid or a word list at exit 0 or 1, and a `--preview` on `--out`'s path would
  replace the grid with its own picture.

**Every refusal here names every offender**, never the first. An output is
checked for a usable location first, and one without is refused for that alone:
calling a directory "the --bank file" as well would be a false sentence about
the operator's path.
"""

from __future__ import annotations

import os
import stat
from collections.abc import Sequence
from pathlib import Path

import cw_config

#: A command line's path flags, as (flag, path) pairs; None is a flag not given.
FlagPaths = Sequence[tuple[str, Path | None]]


def _canonical(path: Path) -> Path:
    """`path` resolved when the filesystem permits, else its lexical absolute path.

    `Path.resolve()` raises `RuntimeError` on a symlink loop on Python 3.12 and
    `OSError` on an unsearchable ancestor; falling back to `os.path.abspath`
    keeps identity comparison from crashing before the refusal path runs.
    """
    try:
        return path.resolve()
    except (OSError, RuntimeError):
        return Path(os.path.abspath(path))


def _case_folds(directory: Path) -> bool:
    """Whether `directory`'s filesystem folds filename case.

    On a platform whose `os.path.normcase` folds case (Windows), that answers
    directly; elsewhere the disk is asked.
    """
    if os.path.normcase("A") == os.path.normcase("a"):  # pragma: only-on win32
        return True
    return _disk_folds_case(directory)  # pragma: only-on posix


def _disk_folds_case(directory: Path) -> bool:
    """Whether `directory`'s disk opens one file under both cases of its name.

    Walks up to the first path component that holds a cased letter and asks the
    filesystem whether its case-swapped spelling names the same inode.
    """
    current = directory
    while current.name and current.name.swapcase() == current.name:
        current = current.parent
    if not current.name:
        return False
    try:
        return os.path.samefile(current, current.with_name(current.name.swapcase()))
    except OSError:
        return False


def same_file(path: Path, other: Path) -> bool:
    """Whether `path` and `other` name one file, however either is spelled.

    Where both exist the filesystem decides, through `os.path.samefile`: one
    device and inode is one file, whether it is reached through another case, a
    symlink, a hard link or `..`. Resolved strings alone are not enough, because
    `resolve()` canonicalizes links and `..` but never case, so on a
    case-insensitive filesystem `BANK.JSON` resolves to a different string that
    opens `bank.json` itself.

    Where either is missing there is no file identity to read, so the resolved
    spellings are compared, folding the final name when both sit in the same
    directory on a case-insensitive filesystem: two new outputs such as
    `OutFile` and `outfile` would otherwise pass this check and overwrite each
    other when written.
    """
    try:
        return os.path.samefile(path, other)
    except OSError:
        pass
    first = _canonical(path)
    second = _canonical(other)
    if first == second:
        return True
    return (
        first.parent == second.parent
        and first.name.casefold() == second.name.casefold()
        and _case_folds(first.parent)
    )


def _location_fault(flag: str, path: Path) -> str | None:
    """Why no file can be written at `path`, or None when one can.

    Uses `os.stat` directly so a symlink loop, an unsearchable parent directory,
    or an overlong file name becomes a clean refusal on every supported Python
    version rather than an unhandled `OSError` on 3.12 or a late write failure
    after a search.
    """
    try:
        info = os.stat(path)
    except FileNotFoundError:
        if not path.parent.is_dir():
            return f"{flag} {path} is in a directory that does not exist: {path.parent}"
        return None
    except NotADirectoryError:  # pragma: only-on posix - Windows says not found
        return f"{flag} {path} is in a directory that does not exist: {path.parent}"
    except OSError as exc:
        return f"cannot check {flag} {path}: {exc}"
    if stat.S_ISDIR(info.st_mode):
        return f"{flag} names a directory, {path}: give the path of a file to write"
    return None


def _clash_faults(
    flag: str, path: Path, inputs: FlagPaths, earlier: Sequence[tuple[str, Path]]
) -> list[str]:
    """Every input, and every earlier output, that the output `path` names.

    Two outputs exist only under `fill`, whose second is the picture of its
    first, which is what the second sentence says.
    """
    reads = [
        f"{flag} names the {name} file {other}: a run never writes over a file it reads"
        for name, other in inputs
        if other is not None and same_file(path, other)
    ]
    writes = [
        f"{flag} names the {name} file {other}: the grid and its picture need two files"
        for name, other in earlier
        if same_file(path, other)
    ]
    return reads + writes


def refuse_unusable_outputs(outputs: FlagPaths, inputs: FlagPaths) -> None:
    """Raise ConfigError naming every output this run may not write to.

    `outputs` are in the order the run writes them, so a later output that
    names an earlier one is refused under its own flag. `inputs` are every file
    the run reads, one pair per path of a repeatable flag.
    """
    faults: list[str] = []
    usable: list[tuple[str, Path]] = []
    for flag, path in outputs:
        if path is None:
            continue
        location = _location_fault(flag, path)
        if location is not None:
            faults.append(location)
            continue
        faults.extend(_clash_faults(flag, path, inputs, usable))
        usable.append((flag, path))
    if faults:
        raise cw_config.ConfigError("; ".join(faults))


def refuse_repeated_inputs(flag: str, paths: Sequence[Path]) -> None:
    """Raise ConfigError naming every file the repeatable input `flag` names twice.

    Used for `--bank`, whose files merge: a bank given twice is merged with
    itself, which adds nothing, and every record in it agrees with itself, so
    no later check would ever notice the slip. Compared by `same_file`, so a
    second spelling of one file is caught too, and before either is read.
    """
    faults = [
        f"{flag} names the same file twice, {first} and {later}: "
        "a file given twice adds nothing"
        for index, later in enumerate(paths)
        for first in paths[:index]
        if same_file(first, later)
    ]
    if faults:
        raise cw_config.ConfigError("; ".join(faults))
