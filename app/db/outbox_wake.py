"""Wake the outbox processor when an outbox insert is committed.

Messages and their outbox rows commit in one MongoDB transaction. Instead of
polling the outbox collection every second, the processor sleeps until this
listener sees that a transaction which inserted into the outbox has committed.

The listener observes the driver's own commands, so no repository has to
remember to signal after each of its transactions, and the signal cannot run
ahead of the commit: it is raised only when ``commitTransaction`` succeeds.
MongoDB change streams would give the same signal across processes but were
rejected for this project (infra ADR 0005); an in-process signal is enough
because each process publishes what it wrote, and leases plus the processor's
slow safety sweep recover rows left behind by a crash or by another process.
"""

from collections.abc import Callable
from typing import Any

from pymongo import monitoring

_MAX_TRACKED = 10_000


class OutboxCommitListener(monitoring.CommandListener):
    """Call ``wake`` after a committed insert into one collection.

    The driver reports each command's start with its session and transaction
    number, and its outcome with only a request ID. This listener therefore
    remembers which transactions inserted into the outbox and which request is
    committing or aborting which transaction. Only identifiers are retained;
    command documents, and so message content, are never stored or logged.

    A wake-up is a hint. A spurious one costs the processor a single indexed
    query; a missed one is covered by its safety sweep. Tracking is bounded so a
    transaction that never reports its end cannot grow memory without limit.
    """

    def __init__(self, collection: str, wake: Callable[[], None]) -> None:
        self._collection = collection
        self._wake = wake
        self._inserted: set[tuple[bytes, int]] = set()
        self._ending: dict[int, tuple[bytes, int]] = {}
        self._standalone: set[int] = set()

    def started(self, event: monitoring.CommandStartedEvent) -> None:
        command: Any = event.command
        key = _transaction_key(command)
        if event.command_name == "insert" and command.get("insert") == self._collection:
            if key is None:
                self._standalone.add(event.request_id)
            else:
                self._inserted.add(key)
        elif event.command_name in ("commitTransaction", "abortTransaction") and key is not None:
            self._ending[event.request_id] = key
        if len(self._inserted) > _MAX_TRACKED or len(self._ending) > _MAX_TRACKED:
            # Losing track only delays those events until the safety sweep.
            self._inserted.clear()
            self._ending.clear()
            self._standalone.clear()

    def succeeded(self, event: monitoring.CommandSucceededEvent) -> None:
        if event.request_id in self._standalone:
            self._standalone.discard(event.request_id)
            self._wake()
            return
        key = self._ending.pop(event.request_id, None)
        if key is None or key not in self._inserted:
            return
        self._inserted.discard(key)
        if event.command_name == "commitTransaction":
            self._wake()

    def failed(self, event: monitoring.CommandFailedEvent) -> None:
        # A failed commit may be retried under the same transaction number, so
        # its insert marker is kept; only the per-request bookkeeping is dropped.
        self._standalone.discard(event.request_id)
        self._ending.pop(event.request_id, None)


def _transaction_key(command: Any) -> tuple[bytes, int] | None:
    """Identify the transaction a command belongs to, or ``None`` outside one."""
    session = command.get("lsid")
    number = command.get("txnNumber")
    if session is None or number is None or command.get("autocommit") is not False:
        return None
    return bytes(session["id"]), int(number)
