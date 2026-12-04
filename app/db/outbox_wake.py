"""Wake outbox publishers when a row is committed instead of polling for one.

A statement-level trigger on ``identity_outbox`` calls ``pg_notify`` and
PostgreSQL delivers the notification only when the inserting transaction
commits. One dedicated connection per process listens for it and wakes every
publisher, so an event leaves within milliseconds of its commit and an idle
process issues no periodic outbox query.

A notification is a hint, never the record of work. It is lost while the
listener connection is down and it carries no row data. The outbox table stays
the only source of truth: publishers still claim rows from it, sweep on every
(re)connection of this listener, and keep a slow safety sweep for anything a
missed notification or an unconfigured listener would otherwise leave pending.
"""

import asyncio
import logging
from contextlib import suppress

import asyncpg

from app.core.config import DatabaseSettings

logger = logging.getLogger(__name__)

IDENTITY_OUTBOX_CHANNEL = "identity_outbox"
_RECONNECT_DELAYS_SECONDS = (1.0, 2.0, 4.0, 8.0, 30.0)


class OutboxWake:
    """Fan one wake signal out to every publisher loop in this process.

    Each publisher subscribes for its own event because several loops share the
    outbox table and one loop consuming a shared event would starve the others.
    """

    def __init__(self) -> None:
        self._events: list[asyncio.Event] = []

    def subscribe(self) -> asyncio.Event:
        """Return an event that is set whenever outbox work may be available."""
        event = asyncio.Event()
        self._events.append(event)
        return event

    def notify(self) -> None:
        """Wake every subscribed publisher; safe to call when none is waiting."""
        for event in self._events:
            event.set()


async def wait_for_outbox_work(
    stop: asyncio.Event, wake: asyncio.Event | None, timeout: float | None
) -> None:
    """Sleep until shutdown, a wake signal, or the bounded safety timeout.

    ``timeout=None`` waits without a deadline and is used only by the listener,
    whose wake condition is the loss of its own connection.

    The wake event is cleared *before* returning to the caller's claim query, so a
    notification that arrives while that query runs is kept for the next wait
    rather than lost between the query and the sleep.
    """
    waiters = [asyncio.ensure_future(stop.wait())]
    if wake is not None:
        waiters.append(asyncio.ensure_future(wake.wait()))
    try:
        bounded = None if timeout is None else max(timeout, 0)
        await asyncio.wait(waiters, timeout=bounded, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for waiter in waiters:
            waiter.cancel()
        if wake is not None:
            wake.clear()


class OutboxWakeListener:
    """Own the dedicated ``LISTEN`` connection and its reconnection.

    The connection is separate from the SQLAlchemy pool because a listening
    connection must stay open and idle; borrowing a pooled one would either pin
    it forever or silently stop listening when it is returned. It executes no
    query after ``LISTEN``, uses the runtime role's existing credentials, and
    needs no extra privilege. Connection failures are retried with a capped
    backoff and never stop publication: the publishers' safety sweep covers the
    gap, and every successful (re)connection wakes them to catch up.
    """

    def __init__(self, database: DatabaseSettings, wake: OutboxWake) -> None:
        self._database = database
        self._wake = wake
        self._stop_requested = asyncio.Event()

    async def run(self) -> None:
        """Listen until shutdown, reconnecting after each lost connection."""
        attempt = 0
        while not self._stop_requested.is_set():
            try:
                await self._listen_until_closed()
                attempt = 0
            except Exception as failure:
                logger.warning(
                    "Outbox wake listener failed failure_type=%s", type(failure).__name__
                )
            delay = _RECONNECT_DELAYS_SECONDS[min(attempt, len(_RECONNECT_DELAYS_SECONDS) - 1)]
            attempt += 1
            with suppress(TimeoutError):
                await asyncio.wait_for(self._stop_requested.wait(), timeout=delay)

    def stop(self) -> None:
        """Request shutdown; :meth:`run` closes the connection and returns."""
        self._stop_requested.set()

    async def _listen_until_closed(self) -> None:
        """Hold one listening connection until it ends or shutdown is requested."""
        closed = asyncio.Event()
        connection = await asyncpg.connect(
            host=self._database.host,
            port=self._database.port,
            database=self._database.name,
            user=self._database.user,
            password=self._database.password.get_secret_value(),
            timeout=self._database.connect_timeout_seconds,
        )
        try:
            connection.add_termination_listener(lambda _connection: closed.set())
            await connection.add_listener(
                IDENTITY_OUTBOX_CHANNEL, lambda *_notification: self._wake.notify()
            )
            logger.debug("Outbox wake listener connected")
            # Rows committed while no connection was listening produced no signal.
            self._wake.notify()
            await wait_for_outbox_work(self._stop_requested, closed, timeout=None)
        finally:
            with suppress(Exception):
                await asyncio.wait_for(connection.close(), timeout=5)
