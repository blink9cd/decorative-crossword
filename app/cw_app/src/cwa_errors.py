"""cwa_errors: the one exception the backend raises for a request it cannot answer.

Its own module because several others raise it (including the request parser, the session
schema the parser calls, and the inside-the-folder check), and the parser imports
the schema: defined in the parser, it would close an import cycle.
"""

from __future__ import annotations


class RequestError(ValueError):
    """A request, a file it names, or a path it implies that the backend refuses.

    Raised while parsing a request, the entry point turns it into exit 2 and one
    stderr line. Raised while handling one, the dispatcher answers it inside the
    envelope with exit 2, so the page shows it beside the action that caused it.
    """
