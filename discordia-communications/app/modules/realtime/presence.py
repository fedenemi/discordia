"""Coordinate presence leases and local observations on authenticated sockets.

MongoDB and Users remain authoritative. Broker messages are only invalidations.
Nothing is re-read on an interval: every heartbeat and every departure publishes an
invalidation, and the two changes that happen with no write at all, an expired lease
and the idle boundary, are read again at the instant the stored rows say they occur.
A timer is otherwise used only to retry something that failed.
Each socket has a lock shared by heartbeats, snapshots and closure so a late renewal
cannot resurrect a removed lease and a snapshot always precedes its changes.
"""

import asyncio
import logging
from collections import OrderedDict
from contextlib import suppress
from dataclasses import dataclass, field
from typing import Literal
from uuid import UUID, uuid4

from fastapi import WebSocket, WebSocketDisconnect
from pydantic import BaseModel, ConfigDict, Field, StrictBool, ValidationError, field_validator
from pymongo.errors import PyMongoError

from app.core.request_context import start_shared_task
from app.integrations.activity_preferences import PreferencesUnavailable
from app.modules.presence.service import effective_presence_for_activity
from app.modules.realtime.adapter import FanoutPublishError

logger = logging.getLogger(__name__)
MAX_HINT_LISTENERS = 128
# Wait before retrying a failed read, listener or lease cleanup, and before re-reading
# users this process holds no invalidation listener for.
RETRY_SECONDS = 5.0
# Read just after a stored deadline so the row has crossed it on the MongoDB clock.
DEADLINE_GRACE_SECONDS = 0.25


class Heartbeat(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["presence.heartbeat.v1"]
    active: StrictBool


class Subscribe(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["presence.subscribe.v1"]
    subscription_id: UUID
    user_ids: list[UUID] = Field(min_length=1, max_length=50)

    @field_validator("user_ids")
    @classmethod
    def unique_users(cls, value):
        if len(value) != len(set(value)):
            raise ValueError("duplicate user IDs")
        return value


class Unsubscribe(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["presence.unsubscribe.v1"]
    subscription_id: UUID


@dataclass
class Observation:
    users: tuple[UUID, ...]
    sequence: int = 0
    statuses: dict[UUID, str] | None = None
    unavailable: bool = False
    # Event-loop time at which this observation must be read again, if any.
    due_at: float | None = None


@dataclass
class SocketState:
    connection_id: UUID = field(default_factory=uuid4)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    observations: dict[UUID, Observation] = field(default_factory=dict)
    closing: bool = False
    registered: bool = False
    user_id: UUID | None = None


class PresenceCoordinator:
    """Keep per-socket ordering while storing no private preference in public frames."""

    def __init__(self, manager, repository, preferences, adapter, idle_seconds: int):
        self.manager, self.repository, self.preferences = manager, repository, preferences
        self.adapter, self.idle_seconds = adapter, idle_seconds
        self.process_id = uuid4()
        self.sockets: dict[WebSocket, SocketState] = {}
        self.task: asyncio.Task | None = None
        self.listeners: dict[UUID, asyncio.Task] = {}
        self.slots = asyncio.Semaphore(16)
        self.preference_versions: OrderedDict[UUID, int] = OrderedDict()
        self.cleanup_tasks: set[asyncio.Task] = set()
        self._wake = asyncio.Event()
        self._retry_at: float | None = None

    async def start(self):
        await self.adapter.start()
        self.task = asyncio.create_task(self._reconcile())

    async def _write(self, socket, data):
        """Bound lock acquisition and writes so a stalled client cannot retain leases."""
        try:
            async with asyncio.timeout(4), self.manager.write_lock_for(socket):
                state = self.sockets.get(socket)
                if self.manager.identity_for(socket) is None or (state and state.closing):
                    return False
                await socket.send_json(data)
            return True
        except (TimeoutError, WebSocketDisconnect, RuntimeError, OSError):
            state = self.sockets.get(socket)
            if state:
                state.closing = True
                # If the cleanup started below fails, the timer loop finishes it.
                self._retry_soon()
            self.manager.forget_identity(socket)
            task = asyncio.create_task(self._retire_socket(socket))
            self.cleanup_tasks.add(task)
            task.add_done_callback(self.cleanup_tasks.discard)
            with suppress(TimeoutError, WebSocketDisconnect, RuntimeError, OSError):
                async with asyncio.timeout(4):
                    await socket.close(code=1011)
            return False

    async def _retire_socket(self, socket):
        """Release all socket resources after its writer failed, outside its state lock."""
        try:
            await self.manager.disconnect(socket)
        except Exception as error:
            logger.warning("Presence socket cleanup failed: %s", type(error).__name__)

    async def _error(self, socket, code):
        await self._write(
            socket,
            {"type": "presence.error.v1", "code": code, "message": "Presence request failed"},
        )

    async def command(self, socket, data):
        """Validate client controls before reserving any resources or trusting IDs."""
        try:
            kind = data.get("type")
            if kind == "presence.heartbeat.v1":
                command = Heartbeat.model_validate(data)
            elif kind == "presence.subscribe.v1":
                command = Subscribe.model_validate(data)
            elif kind == "presence.unsubscribe.v1":
                command = Unsubscribe.model_validate(data)
            else:
                raise ValueError("unknown command")
        except (ValidationError, ValueError):
            await self._error(socket, "invalid_payload")
            return
        identity = self.manager.identity_for(socket)
        if identity is None:
            return
        state = self.sockets.setdefault(socket, SocketState())
        async with state.lock:
            if state.closing or self.manager.identity_for(socket) != identity:
                return
            if isinstance(command, Heartbeat):
                await self._heartbeat(socket, state, identity, command.active)
            elif isinstance(command, Subscribe):
                await self._subscribe(socket, state, command)
            else:
                state.observations.pop(command.subscription_id, None)
                # Listeners for users nobody observes any more are released by the loop.
                self._wake.set()
                await self._write(
                    socket,
                    {
                        "type": "presence.unsubscribed.v1",
                        "subscription_id": str(command.subscription_id),
                    },
                )

    async def _heartbeat(self, socket, state, identity, active):
        state.registered = True
        state.user_id = identity[0]
        try:
            await self.repository.renew(
                state.connection_id, *identity, self.process_id, active=active
            )
        except PyMongoError:
            await self._error(socket, "unavailable")
            return
        if self.manager.identity_for(socket) != identity or state.closing:
            return
        await self._write(
            socket,
            {
                "type": "presence.heartbeat_ack.v1",
                "heartbeat_interval_seconds": 10,
                "lease_timeout_seconds": 30,
                "idle_timeout_seconds": self.idle_seconds,
            },
        )
        await self.invalidate(identity[0])

    async def _subscribe(self, socket, state, command):
        existing = state.observations.get(command.subscription_id)
        if existing is not None and set(existing.users) != set(command.user_ids):
            await self._error(socket, "conflict")
            return
        if existing is None:
            if len(state.observations) >= 10:
                await self._error(socket, "limit_exceeded")
                return
            existing = Observation(tuple(command.user_ids))
            state.observations[command.subscription_id] = existing
        for user in existing.users:
            self._ensure_listener(user)
        await self._refresh(socket, state, command.subscription_id, existing, snapshot=True)

    async def _refresh(self, socket, state, subscription_id, observation, *, snapshot=False):
        """Publish only effective differences; unavailable invalidates the prior baseline."""
        try:
            preferences = await self.preferences.get(list(observation.users))
            live, change_in = await self.repository.activity_until_change(
                list(observation.users), self.idle_seconds
            )
        except (PreferencesUnavailable, PyMongoError, TimeoutError):
            self._schedule(observation, RETRY_SECONDS)
            if state.closing or self.manager.identity_for(socket) is None:
                return
            if not observation.unavailable:
                observation.unavailable = True
                observation.statuses = None
                observation.sequence += 1
                await self._write(
                    socket,
                    {
                        "type": "presence.unavailable.v1",
                        "subscription_id": str(subscription_id),
                        "sequence": str(observation.sequence),
                    },
                )
            return
        self._schedule(
            observation,
            None if change_in is None else change_in + DEADLINE_GRACE_SECONDS,
        )
        if state.closing or self.manager.identity_for(socket) is None:
            return
        statuses = self._statuses(observation.users, preferences, live)
        snapshot = snapshot or observation.statuses is None or observation.unavailable
        changed = (
            statuses
            if snapshot
            else {
                user: value
                for user, value in statuses.items()
                if observation.statuses.get(user) != value
            }
        )
        observation.statuses, observation.unavailable = statuses, False
        if not changed and not snapshot:
            return
        observation.sequence += 1
        await self._write(
            socket,
            {
                "type": "presence.snapshot.v1" if snapshot else "presence.changed.v1",
                "subscription_id": str(subscription_id),
                "sequence": str(observation.sequence),
                "statuses": [
                    {"user_id": str(user), "status": value} for user, value in changed.items()
                ],
            },
        )

    def _schedule(self, observation, seconds):
        """Record when this observation must be read again and tell the timer loop.

        Users beyond the listener bound receive no invalidations in this process, so
        an observation that includes one is also re-read after the retry delay.
        """
        if any(user not in self.listeners for user in observation.users):
            seconds = RETRY_SECONDS if seconds is None else min(seconds, RETRY_SECONDS)
        observation.due_at = (
            None if seconds is None else asyncio.get_running_loop().time() + seconds
        )
        self._wake.set()

    @staticmethod
    def _statuses(users, preferences, live):
        """Mask invisible and absent profiles before considering any connection activity."""
        return {
            user: (
                "offline"
                if user not in preferences
                else effective_presence_for_activity(
                    preferences[user], user in live, live.get(user, False)
                )
            )
            for user in users
        }

    async def invalidate(self, user_id):
        """Publish a content-free hint; a missed one is repaired by the next heartbeat's."""
        with suppress(FanoutPublishError):
            await self.adapter.publish(user_id, "{}")

    def _ensure_listener(self, user_id):
        """Bound broker resources while reconciliation covers users without a listener.

        Each RabbitMQ listener owns a channel and queue. Client-selected UUIDs must
        not allocate an unbounded number of those resources; an observation that
        includes a user without a listener is re-read after the retry delay instead.
        """
        task = self.listeners.get(user_id)
        if task is None and len(self.listeners) >= MAX_HINT_LISTENERS:
            return
        if task is None or task.done():
            self.listeners[user_id] = start_shared_task(self._listen(user_id))

    async def _listen(self, user_id):
        """Ignore hint content and reread authorities; transient loss is reconciled."""
        try:
            async for _ in self.adapter.subscribe(user_id):
                await self.refresh_user(user_id)
        except asyncio.CancelledError:
            raise
        except Exception as error:
            logger.warning("Presence listener failed: %s", type(error).__name__)
            # Start it again after the retry delay, and re-read what it may have missed.
            self._retry_soon()

    async def preference_changed(self, user_id: UUID, version: int):
        """Ignore older hints, then reread Users; events are not a synchronized snapshot.

        This bounded cache is an optimization, not authority. Eviction permits a later
        duplicate to cause an extra read but never publishes the event's private value.
        """
        if version <= self.preference_versions.get(user_id, 0):
            return
        await self.refresh_user(user_id)
        if version > self.preference_versions.get(user_id, 0):
            self.preference_versions[user_id] = version
            self.preference_versions.move_to_end(user_id)
            if len(self.preference_versions) > 4096:
                self.preference_versions.popitem(last=False)

    async def refresh_user(self, user_id):
        """Refresh only observations containing this user after an invalidation."""
        await asyncio.gather(
            *(
                self._refresh_socket(socket, state, user_id)
                for socket, state in tuple(self.sockets.items())
            )
        )

    async def _refresh_socket(self, socket, state, user_id=None):
        async with self.slots, state.lock:
            if state.closing:
                return
            for subscription_id, observation in tuple(state.observations.items()):
                if user_id is None or user_id in observation.users:
                    await self._refresh(socket, state, subscription_id, observation)

    def _retry_soon(self):
        """Ask the timer loop for one maintenance pass after the retry delay."""
        due = asyncio.get_running_loop().time() + RETRY_SECONDS
        self._retry_at = due if self._retry_at is None else min(self._retry_at, due)
        self._wake.set()

    def _next_due_in(self):
        """Seconds until the earliest deadline or retry, or ``None`` when nothing is timed."""
        deadlines = [
            observation.due_at
            for state in self.sockets.values()
            if not state.closing
            for observation in state.observations.values()
            if observation.due_at is not None
        ]
        if self._retry_at is not None:
            deadlines.append(self._retry_at)
        if not deadlines:
            return None
        return max(min(deadlines) - asyncio.get_running_loop().time(), 0)

    async def _reconcile(self):
        """Sleep until a deadline, a retry or a change in what is observed; then act.

        With nothing timed this waits indefinitely and performs no I/O. It replaces a
        loop that re-read every observation every five seconds. Failures inside a pass
        are retried after the retry delay and never end the loop.
        """
        while True:
            timeout = self._next_due_in()
            try:
                async with asyncio.timeout(timeout):
                    await self._wake.wait()
            except TimeoutError:
                pass
            self._wake.clear()
            try:
                await self._maintain()
            except asyncio.CancelledError:
                raise
            except Exception as error:
                logger.warning("Presence maintenance failed: %s", type(error).__name__)
                self._retry_soon()

    async def _maintain(self):
        """Finish failed cleanups, keep listeners matched to observations, read what is due."""
        now = asyncio.get_running_loop().time()
        retry_due = self._retry_at is not None and self._retry_at <= now
        if retry_due:
            self._retry_at = None
        # A socket still marked closing here had its cleanup fail; try again only
        # once the retry delay has passed, not on every wake-up.
        for socket, state in tuple(self.sockets.items()):
            if state.closing and retry_due:
                try:
                    await self.disconnect(socket)
                except PyMongoError:
                    logger.warning("Presence lease cleanup remains unavailable")
        users = {
            user
            for state in self.sockets.values()
            if not state.closing
            for observation in state.observations.values()
            for user in observation.users
        }
        for user in users:
            self._ensure_listener(user)
        for user in set(self.listeners) - users:
            task = self.listeners.pop(user)
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            with suppress(FanoutPublishError, RuntimeError, OSError):
                await self.adapter.release_subscription(user)
        await asyncio.gather(
            *(
                self._refresh_due(socket, state, now, everything=retry_due)
                for socket, state in tuple(self.sockets.items())
            )
        )

    async def _refresh_due(self, socket, state, now, *, everything):
        """Read observations whose deadline passed; after a listener failure, all of them."""
        due = [
            (subscription_id, observation)
            for subscription_id, observation in tuple(state.observations.items())
            if everything or (observation.due_at is not None and observation.due_at <= now)
        ]
        if not due:
            return
        async with self.slots, state.lock:
            if state.closing:
                return
            for subscription_id, observation in due:
                if state.observations.get(subscription_id) is observation:
                    await self._refresh(socket, state, subscription_id, observation)

    async def disconnect(self, socket):
        """Fence late renewals before deleting only this socket's lease."""
        state = self.sockets.get(socket)
        if state is None:
            return
        state.closing = True
        async with state.lock:
            if state.registered:
                try:
                    await self.repository.remove(state.connection_id)
                except PyMongoError:
                    # The socket stays marked closing; the timer loop tries again.
                    self._retry_soon()
                    raise
                if state.user_id:
                    await self.invalidate(state.user_id)
            self.sockets.pop(socket, None)
            self._wake.set()

    async def close(self):
        if self.task:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
        for socket in tuple(self.sockets):
            await self.disconnect(socket)
        if self.cleanup_tasks:
            await asyncio.gather(*self.cleanup_tasks, return_exceptions=True)
        for task in self.listeners.values():
            task.cancel()
        await asyncio.gather(*self.listeners.values(), return_exceptions=True)
        self.listeners.clear()
        await self.adapter.close()
