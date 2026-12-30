"""cwa_bank_extras: cross-bank theme validation, `copy-bank`, and `repair-bank`.

Kept beside `cwa_bank_actions` so each module stays compact and focused while
sharing `editable_bank_path` and the bank size/safety guards.
"""

from __future__ import annotations

import os
import secrets
import stat
from collections.abc import Mapping
from pathlib import Path

import cw_bank
import cw_emit
import cw_input
import cwa_bank_actions
import cwa_envelope
import cwa_errors
import cwa_paths
import cwa_request
import cwa_session

Answer = cwa_envelope.Answer

_EXIT_OK = cwa_bank_actions.EXIT_OK
_EXIT_REFUSED = cwa_bank_actions.EXIT_REFUSED

#: UTF-8 byte-order mark bytes stripped by `repair-bank` (`mode="strip-bom"`).
_UTF8_BOM = b"\xef\xbb\xbf"

#: Maximum suffix attempts when picking a unique filename for `copy-bank`.
_MAX_UNIQUE_SUFFIX = 999

#: Permissions mask for atomic byte copies, matching `cw_emit.write_atomically`.
_NEW_FILE_MODE = 0o666

#: Random bytes in atomic staging filename.
_STAGING_BYTES = 8

#: Valid `repair-bank` modes.
REPAIR_MODES = frozenset({"strip-bom", "replace-invalid-utf8"})


def _session_banks(
    folder: Path, request_banks: tuple[str, ...] | None
) -> tuple[str, ...]:
    """The banks to merge themes from: `request_banks`, else `session.json`'s list."""
    if request_banks is not None:
        return request_banks
    if cwa_session.is_adopted(folder):
        return ()
    try:
        return cwa_session.load_session(folder).banks
    except cwa_errors.RequestError:
        return ()


def _same_path(first: Path, second: Path) -> bool:
    """Whether `first` and `second` refer to the same file (inode or resolved path)."""
    try:
        return os.path.samefile(first, second)
    except OSError:
        try:
            return first.resolve() == second.resolve()
        except OSError:
            return first == second


def session_declared_themes(
    folder: Path,
    target_path: Path,
    target_payload: object,
    request_banks: tuple[str, ...] | None,
) -> Mapping[str, cw_bank.ThemeInfo] | Answer | None:
    """Merged theme map across session peers and `target_payload`, or None if lone.

    Returns an `Answer` (exit 2) when two banks declare the same theme key with
    different label or summary. Unreadable or invalid peer banks are skipped so
    a standalone target bank remains editable even while a peer is broken.
    """
    bank_list = _session_banks(folder, request_banks)
    peers = [
        cwa_paths.read_path(folder, name)
        for name in bank_list
        if not _same_path(cwa_paths.read_path(folder, name), target_path)
    ]
    if not peers:
        return None
    try:
        own_themes = cw_bank.parse_themes(target_payload)
    except cw_bank.BankError as exc:
        return cwa_bank_actions.refused(str(exc))
    merged: dict[str, cw_bank.ThemeInfo] = {}
    origin: dict[str, str] = {}
    sources: list[tuple[str, Mapping[str, cw_bank.ThemeInfo]]] = []
    for peer in peers:
        try:
            payload = cw_bank.read_bank_payload(peer)
            themes = cw_bank.parse_themes(payload)
        except cw_bank.BankError:
            continue
        sources.append((str(peer), themes))
    if not sources:
        return None
    sources.append((target_path.name, own_themes))
    for name, themes in sources:
        for key, info in themes.items():
            prior = merged.get(key)
            if prior is None:
                merged[key] = info
                origin[key] = name
            elif info != prior:
                differ = ", ".join(
                    field
                    for field in ("label", "summary")
                    if getattr(info, field) != getattr(prior, field)
                )
                return cwa_bank_actions.refused(
                    f"theme {key!r} differs between the bank files "
                    f"{origin[key]} and {name}, in its {differ}: each theme needs "
                    "one record"
                )
    return merged


def _read_regular_bytes(path: Path, label: str) -> bytes:
    """Read raw bytes from a regular file up to `MAX_INPUT_BYTES` (no-blocking open)."""
    flags = (
        os.O_RDONLY
        | getattr(os, "O_NONBLOCK", 0)
        | getattr(os, "O_NOCTTY", 0)
        | getattr(os, "O_BINARY", 0)
    )
    try:
        descriptor = os.open(path, flags)
    except OSError as exc:
        raise cwa_errors.RequestError(f"could not read {label}: {exc}") from exc
    try:
        status = os.fstat(descriptor)
        if not stat.S_ISREG(status.st_mode):
            raise cwa_errors.RequestError(f"could not read {label}: not a regular file")
        if status.st_size > cw_input.MAX_INPUT_BYTES:
            raise cwa_errors.RequestError(
                f"could not read {label}: {path} is larger than the "
                f"{cw_input.MAX_INPUT_BYTES // (1024 * 1024)} MiB an input file may be"
            )
        raw = cwa_paths.read_at_most(descriptor, cw_input.MAX_INPUT_BYTES + 1)
    except OSError as exc:
        raise cwa_errors.RequestError(f"could not read {label}: {exc}") from exc
    finally:
        os.close(descriptor)
    if len(raw) > cw_input.MAX_INPUT_BYTES:
        raise cwa_errors.RequestError(
            f"could not read {label}: {path} is larger than the "
            f"{cw_input.MAX_INPUT_BYTES // (1024 * 1024)} MiB an input file may be"
        )
    return raw


def write_bytes_atomically(path: Path, data: bytes) -> None:
    """Write `data` to a sibling temp file and atomically replace `path`."""
    staging = path.parent / f".{path.name}.{secrets.token_hex(_STAGING_BYTES)}.tmp"
    flags = (
        os.O_WRONLY
        | os.O_CREAT
        | os.O_EXCL
        | getattr(os, "O_BINARY", 0)
        | getattr(os, "O_NOFOLLOW", 0)
    )
    try:
        cw_emit.write_atomically(path, data.decode("utf-8"))
        return
    except UnicodeDecodeError:
        pass
    except cw_emit.EmitError as exc:
        raise cwa_errors.RequestError(str(exc)) from exc
    try:
        descriptor = os.open(staging, flags, _NEW_FILE_MODE)
    except OSError as exc:
        raise cwa_errors.RequestError(f"could not write {path}: {exc}") from exc
    try:
        view = memoryview(data)
        written = 0
        while written < len(view):
            wrote = os.write(descriptor, view[written:])
            if wrote == 0:
                raise OSError(f"short write while writing {path}")
            written += wrote
        os.fsync(descriptor)
    except OSError as exc:
        os.close(descriptor)
        try:
            staging.unlink()
        except OSError:  # pragma: no cover - best-effort temp cleanup
            pass
        raise cwa_errors.RequestError(f"could not write {path}: {exc}") from exc
    os.close(descriptor)
    try:
        os.replace(staging, path)
    except OSError as exc:
        try:
            staging.unlink()
        except OSError:  # pragma: no cover - best-effort temp cleanup
            pass
        raise cwa_errors.RequestError(f"could not write {path}: {exc}") from exc


def _unique_bank_target(folder: Path, source_name: str) -> Path:
    """Return an unused project-local `.json` path derived from `source_name`."""
    base = Path(source_name)
    stem = base.stem or "bank"
    for index in range(1, _MAX_UNIQUE_SUFFIX + 1):
        name = f"{stem}.json" if index == 1 else f"{stem}-{index}.json"
        try:
            candidate = cwa_bank_actions.editable_bank_path(folder, name)
        except cwa_errors.RequestError:
            continue
        if not os.path.lexists(candidate):
            return candidate
    raise cwa_errors.RequestError(
        f"could not pick a unique filename for {source_name} in {folder}"
    )


def copy_bank(request: cwa_request.Request) -> Answer:
    """Copy an external `.json` bank into the open project folder so it can be edited."""
    folder = cwa_paths.project_folder(
        cwa_bank_actions.required(request.folder, "folder")
    )
    bank = cwa_bank_actions.required(request.bank, "bank")
    source = cwa_paths.read_path(folder, bank)
    try:
        resolved_source = source.resolve()
    except OSError as exc:
        raise cwa_errors.RequestError(f"could not read {bank}: {exc}") from exc
    if source.suffix.lower() != ".json" or resolved_source.suffix.lower() != ".json":
        raise cwa_errors.RequestError(f"{bank} must be a .json bank file")
    raw = _read_regular_bytes(source, bank)
    if request.target is None:
        dest = _unique_bank_target(folder, source.name)
    else:
        dest = cwa_bank_actions.editable_bank_path(folder, request.target)
        if cwa_paths.has_link_component(folder, Path(request.target)):
            raise cwa_errors.RequestError(
                f"{request.target} is a link, not a bank file"
            )
        if os.path.lexists(dest):
            return cwa_bank_actions.refused(
                f"{dest.relative_to(folder).as_posix()} already exists; "
                "choose a different filename"
            )
    try:
        dest.parent.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise cwa_errors.RequestError(
            f"could not create parent folder for {dest.relative_to(folder).as_posix()}: {exc}"
        ) from exc
    write_bytes_atomically(dest, raw)
    normalized = dest.relative_to(folder).as_posix()
    return Answer(
        exit=_EXIT_OK,
        report=f"copied {bank} to {normalized}\n",
        result={"bank": normalized},
    )


def _decode_with_replacements(data: bytes) -> tuple[str, int]:
    """Decode `data` as UTF-8 in a single pass, counting invalid sequences replaced."""
    text = data.decode("utf-8", errors="replace")
    # Literal U+FFFD bytes already present in `data` decode without being
    # replacements; subtracting them leaves only substituted byte sequences.
    replacements = text.count("\ufffd") - data.count(b"\xef\xbf\xbd")
    return text, replacements


def repair_bank(request: cwa_request.Request) -> Answer:
    """Repair a BOM-prefixed or invalid-UTF-8 project-local bank atomically."""
    folder = cwa_paths.project_folder(
        cwa_bank_actions.required(request.folder, "folder")
    )
    bank = cwa_bank_actions.required(request.bank, "bank")
    mode = cwa_bank_actions.required(request.mode, "mode")
    if mode not in REPAIR_MODES:
        raise cwa_errors.RequestError(
            f"repair mode must be one of {', '.join(sorted(REPAIR_MODES))}"
        )
    path = cwa_bank_actions.editable_bank_path(folder, bank)
    try:
        is_file = path.is_file()
    except OSError as exc:
        raise cwa_errors.RequestError(f"could not inspect {bank}: {exc}") from exc
    if not is_file:
        raise cwa_errors.RequestError(f"{bank} is not a bank file")
    try:
        raw, st_size = cwa_paths.read_verified_bytes(path, cw_input.MAX_INPUT_BYTES)
    except OSError as exc:
        raise cwa_errors.RequestError(f"could not read {bank}: {exc}") from exc
    if st_size > cw_input.MAX_INPUT_BYTES or len(raw) > cw_input.MAX_INPUT_BYTES:
        raise cwa_errors.RequestError(
            f"could not read {bank}: {path} is larger than the "
            f"{cw_input.MAX_INPUT_BYTES // (1024 * 1024)} MiB an input file may be"
        )
    stripped_bom = raw.startswith(_UTF8_BOM)
    body = raw[len(_UTF8_BOM) :] if stripped_bom else raw
    if mode == "strip-bom":
        if not stripped_bom:
            return cwa_bank_actions.refused(f"{bank} does not begin with a UTF-8 BOM")
        try:
            text = body.decode("utf-8")
        except UnicodeDecodeError as exc:
            return cwa_bank_actions.refused(
                f"{bank} also contains invalid UTF-8 bytes ({exc}); "
                "use replace-invalid-utf8 repair instead",
                result={"repairable": "utf8"},
            )
        replacements = 0
    else:
        text, replacements = _decode_with_replacements(body)
        if not stripped_bom and replacements == 0:
            return cwa_bank_actions.refused(
                f"{bank} is already valid UTF-8 without a BOM"
            )
    try:
        cw_emit.write_atomically(path, text)
    except cw_emit.EmitError as exc:
        raise cwa_errors.RequestError(str(exc)) from exc
    return Answer(
        exit=_EXIT_OK,
        report=(
            f"repaired {bank} "
            f"(bom_stripped={stripped_bom}, replacements={replacements})\n"
        ),
        result={
            "repaired": True,
            "stripped_bom": stripped_bom,
            "replacements": replacements,
        },
    )
