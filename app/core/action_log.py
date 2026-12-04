"""Record committed community actions as Info log lines with structured fields.

An Info line answers "who did what to which resource" after the action is
durable, so an incident can be followed through the history without reading the
database. Application services call :func:`log_action` once a mutation has
committed; replays and no-ops that change nothing are not recorded here.

Only identifiers and small outcome values belong in these lines. Names, reasons,
invitation bearers, message content and request bodies are personal or secret
data and must never be passed, which is why the accepted value types exclude
free-form objects. The request identifier and trace identifiers are added by the
log formatter, not by callers.
"""

import logging
from uuid import UUID

logger = logging.getLogger("app.actions")


def log_action(action: str, **fields: UUID | str | int | bool | None) -> None:
    """Write one Info line for a committed action.

    ``action`` is a fixed sentence such as ``"Server created"``; the variable
    parts travel as named fields so they stay searchable JSON members rather than
    text to parse. Fields whose value is ``None`` are omitted. Field names must
    not collide with :class:`logging.LogRecord` attributes such as ``name``.
    """
    extra = {
        name: str(value) if isinstance(value, UUID) else value
        for name, value in fields.items()
        if value is not None
    }
    logger.info(action, extra=extra)
