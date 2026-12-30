"""cwa_bank_stage: append-only chunk staging for large `save-bank` uploads.

Each chunked upload keeps two sibling files inside the project folder:
- `.bank-save-<chunk_id>.tmp`: tiny atomic metadata binding the next expected
  chunk index, accumulated UTF-8 byte count, and canonical bank path;
- `.bank-save-<chunk_id>.data.tmp`: raw UTF-8 chunk bytes, appended per chunk
  (`O(N)` total I/O instead of `O(N^2)` rewrites) and read once on final commit.
"""

from __future__ import annotations

import json
import os
import stat
import time
from pathlib import Path

import cw_emit
import cw_input
import cw_json
import cwa_errors
import cwa_paths

#: Naming and expiry for chunked `save-bank` staging files inside the project folder.
_STAGE_PREFIX = ".bank-save-"
_STAGE_META_SUFFIX = ".tmp"
_STAGE_DATA_SUFFIX = ".data.tmp"
_STAGE_TTL_SECONDS = 3600.0

#: Maximum size of a `.tmp` stage metadata file (index + byte count + JSON bank path).
_MAX_META_BYTES = 8 * 1024

#: Maximum ASCII decimal digits accepted for a stage header integer (guards `int()`).
_MAX_HEADER_DIGITS = 20


def _is_ascii_digits(value: str) -> bool:
    """Whether `value` is 1..`_MAX_HEADER_DIGITS` ASCII decimal digits."""
    return 0 < len(value) <= _MAX_HEADER_DIGITS and value.isascii() and value.isdigit()


def stage_paths(folder: Path, chunk_id: str) -> tuple[Path, Path]:
    """`(meta_path, data_path)` for `chunk_id` inside `folder`."""
    return (
        folder / f"{_STAGE_PREFIX}{chunk_id}{_STAGE_META_SUFFIX}",
        folder / f"{_STAGE_PREFIX}{chunk_id}{_STAGE_DATA_SUFFIX}",
    )


def _unlink_quietly(path: Path) -> None:
    """Remove a temporary staging file if it still exists."""
    try:
        path.unlink()
    except OSError:  # pragma: no cover - cleanup best-effort after missing/gone stage
        pass


def cleanup_stage(meta: Path, data: Path) -> None:
    """Remove both staging files for an upload."""
    _unlink_quietly(meta)
    _unlink_quietly(data)


def sweep_stale_stages(folder: Path) -> None:
    """Remove expired `.bank-save-*.tmp` staging files left by interrupted uploads."""
    cutoff = time.time() - _STAGE_TTL_SECONDS
    try:
        entries = list(folder.iterdir())
    except OSError:  # pragma: no cover - project_folder already validated folder
        return
    for entry in entries:
        if not (
            entry.name.startswith(_STAGE_PREFIX)
            and entry.name.endswith(_STAGE_META_SUFFIX)
        ):
            continue
        try:
            status = entry.lstat()
        except OSError:  # pragma: no cover - concurrent disappearance during sweep
            continue
        if (
            not cwa_paths.is_reparse_or_link(status)
            and stat.S_ISREG(status.st_mode)
            and status.st_mtime < cutoff
        ):
            _unlink_quietly(entry)


def _encode_chunk(text: str, bank: str, meta: Path, data: Path) -> bytes:
    """Encode `text` as strict UTF-8, cleaning up staging files on lone surrogates."""
    try:
        return text.encode("utf-8")
    except UnicodeEncodeError as exc:
        cleanup_stage(meta, data)
        raise cwa_errors.RequestError(f"{bank} is not valid UTF-8: {exc}") from exc


def _format_meta(
    next_index: int,
    total_bytes: int,
    normalized_bank: str,
    meta: Path,
    data: Path,
) -> str:
    """Format the stage header and enforce `_MAX_META_BYTES` before any write."""
    encoded_bank = json.dumps(normalized_bank, ensure_ascii=True)
    payload = f"{next_index}\n{total_bytes}\n{encoded_bank}\n"
    if len(payload.encode("utf-8")) > _MAX_META_BYTES:
        cleanup_stage(meta, data)
        raise cwa_errors.RequestError(
            f"stage metadata for {normalized_bank} exceeds the {_MAX_META_BYTES} byte limit"
        )
    return payload


def _write_meta(
    meta: Path,
    data: Path,
    payload: str,
) -> None:
    """Atomically write a pre-validated stage header."""
    try:
        cw_emit.write_atomically(meta, payload)
    except cw_emit.EmitError as exc:
        cleanup_stage(meta, data)
        raise cwa_errors.RequestError(str(exc)) from exc


def _read_meta(meta: Path, data: Path, bank: str) -> tuple[int, int, str]:
    """Read and validate `(expected_index, staged_bytes, staged_bank)` from `meta`."""
    try:
        raw_bytes, st_size = cwa_paths.read_verified_bytes(meta, _MAX_META_BYTES)
    except FileNotFoundError:
        raise cwa_errors.RequestError(
            f"no staged upload found for {bank}; start from chunk 0"
        ) from None
    except (OSError, cwa_errors.RequestError) as exc:
        cleanup_stage(meta, data)
        raise cwa_errors.RequestError(
            f"staged upload for {bank} is corrupted: {exc}"
        ) from exc
    if st_size > _MAX_META_BYTES or len(raw_bytes) > _MAX_META_BYTES:
        cleanup_stage(meta, data)
        raise cwa_errors.RequestError(f"staged upload for {bank} is corrupted")
    try:
        raw = raw_bytes.decode("utf-8")
    except UnicodeDecodeError as exc:
        cleanup_stage(meta, data)
        raise cwa_errors.RequestError(f"could not read staged upload: {exc}") from exc
    lines = raw.split("\n")
    if (
        len(lines) != 4
        or lines[3] != ""
        or not _is_ascii_digits(lines[0])
        or not _is_ascii_digits(lines[1])
    ):
        cleanup_stage(meta, data)
        raise cwa_errors.RequestError(f"staged upload for {bank} is corrupted")
    try:
        staged_bank = cw_json.loads(lines[2])
    except ValueError:
        cleanup_stage(meta, data)
        raise cwa_errors.RequestError(
            f"staged upload for {bank} is corrupted"
        ) from None
    if not isinstance(staged_bank, str):
        cleanup_stage(meta, data)
        raise cwa_errors.RequestError(f"staged upload for {bank} is corrupted")
    return int(lines[0]), int(lines[1]), staged_bank


def _append_data(
    data: Path, payload: bytes, expected_size: int, bank: str, meta: Path
) -> None:
    """Append `payload` directly to `data` after verifying link, identity, and prior size."""
    try:
        fd, status = cwa_paths.open_verified(data, cwa_paths.append_flags())
    except (OSError, cwa_errors.RequestError) as exc:
        cleanup_stage(meta, data)
        raise cwa_errors.RequestError(
            f"staged upload for {bank} is corrupted: {exc}"
        ) from exc
    corrupted = False
    write_error: OSError | None = None
    try:
        if status.st_size != expected_size:
            corrupted = True
        else:
            view = memoryview(payload)
            written = 0
            while written < len(view):
                wrote = os.write(fd, view[written:])
                if wrote == 0:
                    corrupted = True
                    break
                written += wrote
    except OSError as exc:
        write_error = exc
    finally:
        os.close(fd)
    if write_error is not None:
        cleanup_stage(meta, data)
        raise cwa_errors.RequestError(
            f"could not append staged upload for {bank}: {write_error}"
        ) from write_error
    if corrupted:
        cleanup_stage(meta, data)
        raise cwa_errors.RequestError(f"staged upload for {bank} is corrupted")


def _read_staged_data(data: Path, expected_size: int, bank: str, meta: Path) -> str:
    """Read raw accumulated UTF-8 bytes verbatim once on final commit."""
    try:
        raw_bytes, st_size = cwa_paths.read_verified_bytes(data, expected_size)
    except (OSError, cwa_errors.RequestError) as exc:
        cleanup_stage(meta, data)
        raise cwa_errors.RequestError(
            f"staged upload for {bank} is corrupted: {exc}"
        ) from exc
    if st_size != expected_size or len(raw_bytes) != expected_size:
        cleanup_stage(meta, data)
        raise cwa_errors.RequestError(f"staged upload for {bank} is corrupted")
    try:
        return raw_bytes.decode("utf-8")
    except UnicodeDecodeError as exc:
        cleanup_stage(meta, data)
        raise cwa_errors.RequestError(f"could not read staged upload: {exc}") from exc


def stage_chunk(
    folder: Path,
    chunk_id: str,
    normalized_bank: str,
    bank: str,
    text: str,
    chunk_index: int,
    *,
    done: bool,
) -> tuple[str | None, int]:
    """Stage or finish a chunked upload; returns `(combined_or_none, total_bytes)`."""
    meta, data = stage_paths(folder, chunk_id)
    chunk_bytes = _encode_chunk(text, bank, meta, data)
    if chunk_index == 0:
        sweep_stale_stages(folder)
        total_bytes = len(chunk_bytes)
        if total_bytes > cw_input.MAX_INPUT_BYTES:
            cleanup_stage(meta, data)
            raise cwa_errors.RequestError(
                f"{bank} is larger than the {cw_input.MAX_INPUT_BYTES} bytes a bank may be"
            )
        if done:
            cleanup_stage(meta, data)
            return text, total_bytes
        meta_payload = _format_meta(1, total_bytes, normalized_bank, meta, data)
        try:
            cw_emit.write_atomically(data, text)
        except (
            cw_emit.EmitError
        ) as exc:  # pragma: no cover - mirrors write_atomically test
            cleanup_stage(meta, data)
            raise cwa_errors.RequestError(str(exc)) from exc
        _write_meta(meta, data, meta_payload)
        return None, total_bytes

    expected, staged_bytes, staged_bank = _read_meta(meta, data, bank)
    if staged_bank != normalized_bank:
        cleanup_stage(meta, data)
        raise cwa_errors.RequestError(
            f"staged upload {chunk_id} belongs to {staged_bank}, not {normalized_bank}"
        )
    if chunk_index != expected:
        cleanup_stage(meta, data)
        raise cwa_errors.RequestError(
            f"expected chunk {expected} for {bank}, got {chunk_index}"
        )
    total_bytes = staged_bytes + len(chunk_bytes)
    if total_bytes > cw_input.MAX_INPUT_BYTES:
        cleanup_stage(meta, data)
        raise cwa_errors.RequestError(
            f"{bank} is larger than the {cw_input.MAX_INPUT_BYTES} bytes a bank may be"
        )
    if not done:
        meta_payload = _format_meta(
            chunk_index + 1, total_bytes, normalized_bank, meta, data
        )
        _append_data(data, chunk_bytes, staged_bytes, bank, meta)
        _write_meta(meta, data, meta_payload)
        return None, total_bytes
    existing = _read_staged_data(data, staged_bytes, bank, meta)
    cleanup_stage(meta, data)
    return existing + text, total_bytes
