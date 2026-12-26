"""cwa_dispatch: the backend's action registry, and the handler each action runs.

`ACTION_NAMES` is every action the app's manifest may name, the one list the
manifest and the handler table are checked against. `HANDLERS` maps each of
them to its handler; a name with no handler is refused cleanly (`handler_for`),
as a request the backend could not answer.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from types import MappingProxyType

import cwa_envelope
import cwa_errors
import cwa_project_actions as project
import cwa_request
import cwa_run_actions as run

#: A handler: one parsed request in, one answer out.
Handler = Callable[[cwa_request.Request], cwa_envelope.Answer]

#: Every action the app may ask for, in the order the manifest lists them.
ACTION_NAMES: tuple[str, ...] = (
    "new-project",
    "open-project",
    "save-session",
    "check-mask",
    "bank-answers",
    "read-bank",
    "save-bank",
    "copy-bank",
    "repair-bank",
    "import-words",
    "read-report",
    "read-list",
    "save-list",
    "read-mask",
    "read-grid",
    "save-grid",
    "delete-round",
    "reset-session",
    "command-line",
    "fill",
    "gaps",
    "shade",
    "preview",
)

#: The handler of each action.
HANDLERS: Mapping[str, Handler] = MappingProxyType(
    {
        "new-project": project.new_project,
        "open-project": project.open_project,
        "save-session": project.save_session,
        "check-mask": project.check_mask,
        "bank-answers": project.bank_answers,
        "read-bank": project.read_bank,
        "save-bank": project.save_bank,
        "copy-bank": project.copy_bank,
        "repair-bank": project.repair_bank,
        "import-words": project.import_words,
        "read-report": project.read_report,
        "read-list": project.read_list,
        "save-list": project.save_list,
        "read-mask": project.read_mask,
        "read-grid": project.read_grid,
        "save-grid": project.save_grid,
        "delete-round": project.delete_round,
        "reset-session": project.reset_session,
        "command-line": project.command_line,
        "fill": run.fill,
        "gaps": run.gaps,
        "shade": run.shade,
        "preview": run.preview,
    }
)


def handler_for(action: str) -> Handler:
    """`action`'s handler, or RequestError when it has none yet."""
    handler = HANDLERS.get(action)
    if handler is None:
        raise cwa_errors.RequestError(
            f"the action {action} has no handler in this backend"
        )
    return handler


def answer(request: cwa_request.Request) -> str:
    """The envelope answering `request`; a refusal or oversize reply is exit 2."""
    try:
        reply = handler_for(request.action)(request)
    except cwa_errors.RequestError as exc:
        reply = cwa_envelope.Answer(
            exit=project.EXIT_REFUSED,
            report=f"{cwa_envelope.bounded_reason(str(exc))}\n",
            result={},
        )
    try:
        return reply.render(request.action)
    except cwa_envelope.ReplyTooLargeError as exc:
        return cwa_envelope.Answer(
            exit=project.EXIT_REFUSED,
            report=f"{cwa_envelope.bounded_reason(str(exc))}\n",
            result={},
        ).render(request.action)
