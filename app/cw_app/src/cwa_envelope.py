"""cwa_envelope: the one JSON object every answered request prints.

The envelope is `{"schema", "action", "exit", "report", "warnings", "result"}`.
`exit` is the crossword's own exit code (0, 1, or 2), carried inside the reply,
because the process itself exits 0 whenever it answered.
"""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import TypeVar

import cwa_errors

#: The envelope's own schema version; a reader refuses one it does not know.
SCHEMA = 1

#: The largest reply the app shell reads from stdout, in bytes (1 MiB).
MAX_REPLY_BYTES = 1024 * 1024

#: Encoded byte budget for a run's `report` text inside the IPC reply.
REPORT_BUDGET = 256 * 1024

#: Encoded byte budget for `shade`'s `found` list inside the IPC reply.
FOUND_BUDGET = 256 * 1024

#: Encoded byte budget for a refusal reason so error messages never blow the cap.
REASON_BUDGET = 4 * 1024

#: Encoded byte budget for `warnings` inside an IPC reply.
WARNINGS_BUDGET = 64 * 1024

#: Maximum raw byte size of an inline SVG carried inside an IPC reply.
SVG_BUDGET = 512 * 1024

#: Encoded byte budget for `session.mask` inside an `open-project` reply.
MASK_BUDGET = 256 * 1024

#: Warning emitted when an inline SVG is omitted to fit `MAX_REPLY_BYTES`.
SVG_OMITTED_WARNING = (
    "the preview SVG was omitted because it exceeds the app's reply limit"
)

#: Note appended to a report truncated to fit the IPC reply.
_REPORT_CUT_NOTE = (
    "\n[report truncated to fit the app's 1 MiB reply limit; "
    "use View full report or Reveal report for the complete text]\n"
)

#: Note appended to a refusal reason truncated to fit `REASON_BUDGET`.
_REASON_CUT_NOTE = " [truncated to fit the app's reply limit]"

#: Note appended to `warnings` when truncated to fit `WARNINGS_BUDGET`.
_WARNINGS_CUT_NOTE = "additional warnings were truncated to fit the app's reply"

_T = TypeVar("_T")


class ReplyTooLargeError(ValueError):
    """Raised when a serialized envelope exceeds `MAX_REPLY_BYTES`."""


def encoded_size(value: object) -> int:
    """Byte length of `value` as ASCII JSON inside an envelope."""
    return len(json.dumps(value, ensure_ascii=True))


def cut_text(text: str, budget: int) -> tuple[str, bool]:
    """Longest prefix of `text` whose ASCII JSON fits `budget`, and whether cut."""
    if encoded_size(text) <= budget:
        return text, False
    low, high = 0, min(len(text), max(0, budget))
    while low < high:
        middle = (low + high + 1) // 2
        if encoded_size(text[:middle]) <= budget:
            low = middle
        else:
            high = middle - 1
    return text[:low], True


def cut_list(items: Sequence[_T], budget: int) -> tuple[list[_T], bool]:
    """Longest leading prefix of `items` whose ASCII JSON array fits `budget`."""
    kept: list[_T] = []
    # Two brackets, plus each item and its ", " separator.
    used = 2
    for item in items:
        used += encoded_size(item) + 2
        if used > budget:
            return kept, True
        kept.append(item)
    return kept, False


def bounded_report(report: str) -> tuple[str, tuple[str, ...]]:
    """`report` within `REPORT_BUDGET`, plus a warning when truncated."""
    budget = max(0, REPORT_BUDGET - encoded_size(_REPORT_CUT_NOTE))
    text, cut = cut_text(report, budget)
    if not cut:
        return report, ()
    return text + _REPORT_CUT_NOTE, ("the report was truncated to fit the app's reply",)


def bounded_reason(reason: str) -> str:
    """Refusal `reason` within `REASON_BUDGET`, noting truncation when cut."""
    budget = max(0, REASON_BUDGET - encoded_size(_REASON_CUT_NOTE + "\n"))
    text, cut = cut_text(reason, budget)
    return text + _REASON_CUT_NOTE if cut else reason


def bounded_found(
    items: Sequence[dict[str, object]], *, budget: int | None = None
) -> tuple[list[dict[str, object]], tuple[str, ...]]:
    """`shade`'s `found` placements within `FOUND_BUDGET`, plus a warning when cut."""
    limit = FOUND_BUDGET if budget is None else budget
    kept, cut = cut_list(items, limit)
    if not cut:
        return kept, ()
    return kept, ("found words were truncated to fit the app's reply",)


def bounded_warnings(
    items: Sequence[str], *, budget: int | None = None
) -> tuple[str, ...]:
    """`items` within `WARNINGS_BUDGET`, appending a truncation note when cut."""
    limit = WARNINGS_BUDGET if budget is None else budget
    note_cost = encoded_size(_WARNINGS_CUT_NOTE) + 2
    kept, cut = cut_list(items, max(0, limit - note_cost))
    if not cut:
        return tuple(kept)
    return (*kept, _WARNINGS_CUT_NOTE)


def envelope(
    action: str,
    exit_code: int,
    report: str,
    warnings: Sequence[str],
    result: Mapping[str, object],
) -> str:
    """The envelope for one answered action, as one line of ASCII JSON.

    ASCII so the bytes on stdout do not depend on the stream's encoding, and one
    line so a reader that splits on newlines still meets one object. Raises
    `ReplyTooLargeError` if the encoded line plus its trailing newline exceeds
    `MAX_REPLY_BYTES`.
    """
    encoded = json.dumps(
        {
            "schema": SCHEMA,
            "action": action,
            "exit": exit_code,
            "report": report,
            "warnings": list(warnings),
            "result": dict(result),
        },
        ensure_ascii=True,
    )
    if len(encoded) + 1 > MAX_REPLY_BYTES:
        raise ReplyTooLargeError(
            f"{action} reply ({len(encoded) + 1} bytes) exceeds the "
            f"{MAX_REPLY_BYTES}-byte reply limit"
        )
    return encoded


@dataclass(frozen=True)
class Answer:
    """What a handler returns: the crossword-style exit code, its report, its result."""

    exit: int
    report: str
    result: Mapping[str, object]
    warnings: tuple[str, ...] = field(default=())

    def render(self, action: str) -> str:
        """This answer as the envelope for `action`."""
        return envelope(action, self.exit, self.report, self.warnings, self.result)


def fit_answer(
    action: str,
    exit_code: int,
    report: str,
    result: dict[str, object],
    warnings: Sequence[str],
    *,
    svg_omitted: bool = False,
) -> Answer:
    """Verify `action`'s reply fits `MAX_REPLY_BYTES`, omitting inline SVG if needed."""
    if svg_omitted:
        result["svg_omitted"] = True
    bounded = bounded_warnings(warnings)
    answer = Answer(exit=exit_code, report=report, result=result, warnings=bounded)
    try:
        answer.render(action)
    except ReplyTooLargeError as exc:
        if result.get("svg") is None:
            raise cwa_errors.RequestError(str(exc)) from exc
        result["svg"] = None
        result["svg_omitted"] = True
        omitted_warnings = bounded_warnings((SVG_OMITTED_WARNING, *bounded))
        answer = Answer(
            exit=exit_code, report=report, result=result, warnings=omitted_warnings
        )
        try:
            answer.render(action)
        except ReplyTooLargeError as second_exc:
            raise cwa_errors.RequestError(str(second_exc)) from second_exc
    return answer
