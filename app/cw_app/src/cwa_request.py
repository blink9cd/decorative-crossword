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
    source_round: int | None = None
    round_number: int | None = None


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


#: The fields of the three actions that read a round: the session, and which round.
_READ_FIELDS = (frozenset({"folder", "session", "round"}), frozenset[str]())

#: Each action with a request shape: its required fields, then its optional ones.
REQUEST_FIELDS: Mapping[str, tuple[frozenset[str], frozenset[str]]] = MappingProxyType(
    {
        "new-project": (frozenset({"folder"}), frozenset()),
        "open-project": (frozenset({"folder"}), frozenset()),
        "save-session": (frozenset({"folder", "session"}), frozenset()),
        "check-mask": (frozenset({"mask"}), frozenset()),
        "bank-answers": (frozenset({"folder", "banks"}), frozenset()),
        "read-bank": (frozenset({"folder", "bank"}), frozenset()),
        "save-bank": (frozenset({"folder", "bank", "text"}), frozenset()),
        "command-line": (frozenset({"folder", "session"}), frozenset({"source_round"})),
        "fill": (frozenset({"folder", "session"}), frozenset({"source_round"})),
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
        source_round=_source_round(body.get("source_round")),
        round_number=_optional(body, "round", _round),
    )
