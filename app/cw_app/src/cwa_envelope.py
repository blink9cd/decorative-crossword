"""cwa_envelope: the one JSON object every answered request prints.

The envelope is `{"schema", "action", "exit", "report", "warnings", "result"}`.
`exit` is the crossword's own exit code (0, 1, or 2), carried inside the reply,
because the process itself exits 0 whenever it answered.
"""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field

#: The envelope's own schema version; a reader refuses one it does not know.
SCHEMA = 1

#: The largest reply the app shell reads from stdout, in bytes (1 MiB).
MAX_REPLY_BYTES = 1024 * 1024


def envelope(
    action: str,
    exit_code: int,
    report: str,
    warnings: Sequence[str],
    result: Mapping[str, object],
) -> str:
    """The envelope for one answered action, as one line of ASCII JSON.

    ASCII so the bytes on stdout do not depend on the stream's encoding, and one
    line so a reader that splits on newlines still meets one object.
    """
    return json.dumps(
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
