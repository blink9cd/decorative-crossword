"""cwa_request: one request file's bytes, read into a typed `Request` for one action.

The request is untrusted: it arrives from a web page through the app's shell.
So every byte sequence either becomes a `Request` or raises `RequestError`,
never anything else; the property suite holds the parser to that.

Each action reads its own fields (`REQUEST_FIELDS`), and a field it does not
read is refused rather than ignored, so a page sending a misspelled field
learns so at once. A folder must be absolute: the backend runs in no
particular working directory, so a relative one would mean nothing.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from types import MappingProxyType
from typing import TypeVar

import cw_json
import cw_text
import cwa_errors
import cwa_schema

#: Re-exported: the error a request is refused with.
RequestError = cwa_errors.RequestError

#: Whatever one field reader returns.
_T = TypeVar("_T")

#: The largest request accepted, in bytes: the shell's own message cap.
MAX_REQUEST_BYTES = 4 * 1024 * 1024


#: Safe identifier for staged chunked bank saves (no path separators or dots).
_CHUNK_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")

#: Lowercase SHA-256 hex digest for verifying a bank did not change mid-read.
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")


@dataclass(frozen=True)
class Request:
    """One parsed request: the action, and whichever of its fields that action reads."""

    action: str
    folder: Path | None = None
    session: cwa_schema.Session | None = None
    mask: tuple[str, ...] | None = None
    banks: tuple[str, ...] | None = None
    bank: str | None = None
    text: str | None = None
    offset: int | None = None
    limit: int | None = None
    expected_sha256: str | None = None
    chunk_id: str | None = None
    chunk_index: int | None = None
    done: bool | None = None
    source_path: str | None = None
    words_text: str | None = None
    create: bool | None = None
    source_round: int | None = None
    round_number: int | None = None
    target: str | None = None
    mode: str | None = None
    path: str | None = None
    rows: tuple[str, ...] | None = None
    kind: str | None = None
    preserve_mask: bool | None = None


def _folder(value: object) -> Path:
    """An absolute project folder."""
    if not cwa_schema.is_text(value):
        raise RequestError("folder must be non-empty text")
    path = Path(str(value))
    if not path.is_absolute():
        raise RequestError(f"folder must be an absolute path, not {value!r}")
    return path


def _mask(value: object) -> tuple[str, ...]:
    """Mask rows: any text, judged later by the mask check."""
    if not isinstance(value, list) or not all(isinstance(row, str) for row in value):
        raise RequestError("mask must be a list of text rows")
    return tuple(value)


def _banks(value: object) -> tuple[str, ...]:
    """Bank paths, each non-empty text."""
    if not isinstance(value, list) or not all(
        cwa_schema.is_text(item) for item in value
    ):
        raise RequestError("banks must be a list of non-empty paths")
    return tuple(value)


def _bank(value: object) -> str:
    """One bank path, non-empty text."""
    if not cwa_schema.is_text(value):
        raise RequestError("bank must be a non-empty path")
    return str(value)


def _text(value: object) -> str:
    """Raw bank JSON text submitted for saving."""
    if not isinstance(value, str):
        raise RequestError("text must be a string")
    return value


def _non_negative_int(name: str) -> Callable[[object], int]:
    """Reader for a non-negative integer field named `name`."""

    def read(value: object) -> int:
        if isinstance(value, bool) or not isinstance(value, int) or value < 0:
            raise RequestError(f"{name} must be a non-negative integer")
        return value

    return read


def _positive_int(name: str) -> Callable[[object], int]:
    """Reader for a positive integer field named `name`."""

    def read(value: object) -> int:
        if isinstance(value, bool) or not isinstance(value, int) or value < 1:
            raise RequestError(f"{name} must be a positive integer")
        return value

    return read


def _bool_field(name: str) -> Callable[[object], bool]:
    """Reader for a boolean field named `name`."""

    def read(value: object) -> bool:
        if not isinstance(value, bool):
            raise RequestError(f"{name} must be a boolean")
        return value

    return read


def _expected_sha256(value: object) -> str:
    """Optional 64-character lowercase hex digest for chunked reads."""
    if not isinstance(value, str) or not _SHA256_RE.fullmatch(value):
        raise RequestError(
            "expected_sha256 must be a 64-character lowercase hex digest"
        )
    return value


def _chunk_id(value: object) -> str:
    """Safe upload token for chunked bank saves."""
    if not isinstance(value, str) or not _CHUNK_ID_RE.fullmatch(value):
        raise RequestError(
            "chunk_id must be 1 to 64 letters, digits, underscores, or hyphens"
        )
    return value


def _words_text(value: object) -> str:
    """Raw pasted word-list text submitted for importing."""
    if not isinstance(value, str):
        raise RequestError("words_text must be a string")
    return value


def _source_round(value: object) -> int | None:
    """null, or the number of a round, from 1."""
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise RequestError("source_round must be null or a round number from 1")
    return value


def _round(value: object) -> int:
    """The number of a round, from 1: the round `gaps`, `shade`, or `preview` reads."""
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise RequestError("round must be a round number from 1")
    return value


def _rows(value: object) -> tuple[str, ...]:
    """Grid rows submitted to `save-grid`: a list of text rows."""
    if not isinstance(value, list) or not all(isinstance(row, str) for row in value):
        raise RequestError("rows must be a list of text rows")
    return tuple(value)


def _optional_text(name: str) -> Callable[[object], str | None]:
    """Reader for a nullable non-empty text field named `name`."""

    def read(value: object) -> str | None:
        if value is None:
            return None
        if not cwa_schema.is_text(value):
            raise RequestError(f"{name} must be null or non-empty text")
        return str(value)

    return read


def _non_empty_text(name: str) -> Callable[[object], str]:
    """Reader for a required non-empty text field named `name`."""

    def read(value: object) -> str:
        if not cwa_schema.is_text(value):
            raise RequestError(f"{name} must be non-empty text")
        return str(value)

    return read


#: The fields of the three actions that read a round: the session, and which round.
_READ_FIELDS = (frozenset({"folder", "session", "round"}), frozenset[str]())

#: Each action with a request shape: its required fields, then its optional ones.
REQUEST_FIELDS: Mapping[str, tuple[frozenset[str], frozenset[str]]] = MappingProxyType(
    {
        "new-project": (frozenset({"folder"}), frozenset()),
        "open-project": (frozenset({"folder"}), frozenset()),
        "save-session": (
            frozenset({"folder", "session"}),
            frozenset({"preserve_mask"}),
        ),
        "check-mask": (frozenset({"mask"}), frozenset()),
        "bank-answers": (
            frozenset({"folder", "banks"}),
            frozenset({"offset", "limit"}),
        ),
        "read-bank": (
            frozenset({"folder", "bank"}),
            frozenset({"offset", "expected_sha256"}),
        ),
        "save-bank": (
            frozenset({"folder", "bank", "text"}),
            frozenset({"chunk_id", "chunk_index", "done", "banks"}),
        ),
        "copy-bank": (frozenset({"folder", "bank"}), frozenset({"target"})),
        "repair-bank": (frozenset({"folder", "bank", "mode"}), frozenset()),
        "import-words": (
            frozenset({"folder", "bank"}),
            frozenset({"source_path", "words_text", "create", "banks"}),
        ),
        "read-report": (
            frozenset({"folder"}),
            frozenset({"round", "kind", "offset", "expected_sha256"}),
        ),
        "read-list": (
            frozenset({"folder", "path"}),
            frozenset({"offset", "expected_sha256"}),
        ),
        "save-list": (
            frozenset({"folder", "path", "text"}),
            frozenset({"create"}),
        ),
        "read-mask": (frozenset({"folder", "path"}), frozenset()),
        "read-grid": (frozenset({"folder", "round"}), frozenset()),
        "save-grid": (
            frozenset({"folder", "round", "rows"}),
            frozenset({"expected_sha256"}),
        ),
        "delete-round": (frozenset({"folder", "round"}), frozenset()),
        "reset-session": (frozenset({"folder"}), frozenset()),
        "command-line": (
            frozenset({"folder", "session"}),
            frozenset({"source_round", "source_path", "mode", "round"}),
        ),
        "fill": (
            frozenset({"folder", "session"}),
            frozenset({"source_round", "source_path"}),
        ),
        "gaps": _READ_FIELDS,
        "shade": _READ_FIELDS,
        "preview": _READ_FIELDS,
    }
)


def _payload_object(payload: bytes) -> dict[str, object]:
    """`payload` decoded as one JSON object, or RequestError."""
    if len(payload) > MAX_REQUEST_BYTES:
        raise RequestError(f"the request is over {MAX_REQUEST_BYTES} bytes")
    try:
        text = payload.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise RequestError(f"the request is not UTF-8: {exc}") from exc
    try:
        value = cw_json.loads(text)
    except ValueError as exc:
        raise RequestError(f"the request is not valid JSON: {exc}") from exc
    if not isinstance(value, dict):
        raise RequestError("the request must be a JSON object")
    return value


def _optional(
    body: Mapping[str, object], key: str, read: Callable[[object], _T]
) -> _T | None:
    """`read` applied to `body[key]`, or None when the request does not carry `key`."""
    return read(body[key]) if key in body else None


def _check_fields(action: str, body: Mapping[str, object]) -> None:
    """RequestError when `body` lacks a required field or holds one `action` does not read."""
    required, optional = REQUEST_FIELDS[action]
    missing = sorted(required - set(body))
    if missing:
        raise RequestError(f"{action} needs the field {cw_text.shown(missing[0])}")
    unknown = sorted(set(body) - required - optional)
    if unknown:
        raise RequestError(
            f"{action} does not read the field {cw_text.shown(unknown[0])}"
        )


# fuzz-target
def parse_request(action: str, payload: bytes) -> Request:
    """The request `payload` holds for `action`, or RequestError saying why not."""
    if action not in REQUEST_FIELDS:
        raise RequestError(f"no request shape is defined for the action {action}")
    body = _payload_object(payload)
    _check_fields(action, body)
    return Request(
        action=action,
        folder=_optional(body, "folder", _folder),
        session=_optional(body, "session", cwa_schema.parse_session),
        mask=_optional(body, "mask", _mask),
        banks=_optional(body, "banks", _banks),
        bank=_optional(body, "bank", _bank),
        text=_optional(body, "text", _text),
        offset=_optional(body, "offset", _non_negative_int("offset")),
        limit=_optional(body, "limit", _positive_int("limit")),
        expected_sha256=_optional(body, "expected_sha256", _expected_sha256),
        chunk_id=_optional(body, "chunk_id", _chunk_id),
        chunk_index=_optional(body, "chunk_index", _non_negative_int("chunk_index")),
        done=_optional(body, "done", _bool_field("done")),
        source_path=_optional(body, "source_path", _optional_text("source_path")),
        words_text=_optional(body, "words_text", _words_text),
        create=_optional(body, "create", _bool_field("create")),
        source_round=_source_round(body.get("source_round")),
        round_number=_optional(body, "round", _round),
        target=_optional(body, "target", _optional_text("target")),
        mode=_optional(body, "mode", _non_empty_text("mode")),
        path=_optional(body, "path", _non_empty_text("path")),
        rows=_optional(body, "rows", _rows),
        kind=_optional(body, "kind", _non_empty_text("kind")),
        preserve_mask=_optional(body, "preserve_mask", _bool_field("preserve_mask")),
    )
