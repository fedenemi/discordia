"""Own personal DM live scopes on the existing authenticated socket.

One transient broker subscription per local user receives both sides of private
conversations across processes. It is bound before ready; HTTP provides durable
recovery. The coordinator owns listener cancellation, bounded writes and duplicate
suppression, while ConnectionManager remains the identity and socket-write owner.
"""

import asyncio
from collections import OrderedDict
from contextlib import suppress
from uuid import UUID

from fastapi import WebSocket, WebSocketDisconnect
from pydantic import ValidationError
from pymongo.errors import PyMongoError

from app.core.request_context import start_shared_task
from app.modules.messages.direct_schemas import DirectDelete, DirectEdit, DirectEvent, DirectSend
from app.modules.messages.direct_service import DirectError, DirectService
from app.modules.realtime.adapter import FanoutAdapter, FanoutSubscriptionError


class DirectMessaging:
    """Admit only Gateway-derived personal scopes, independent of selected channels.

    Participants are immutable, but every broker delivery still verifies its
    conversation through the service and rechecks socket identity after that await.
    Revoked sockets cannot be revived by a late directory or history response.
    """

    def __init__(self, manager, adapter: FanoutAdapter, service: DirectService) -> None:
        self.manager = manager
        self.adapter = adapter
        self.service = service
        self.sockets: dict[UUID, set[WebSocket]] = {}
        self.users: dict[WebSocket, UUID] = {}
        self.tasks: dict[UUID, asyncio.Task] = {}
        self.failed_listeners: set[UUID] = set()
        self.lock = asyncio.Lock()
        self.revisions: dict[WebSocket, OrderedDict] = {}
        self.sequences: dict[WebSocket, OrderedDict] = {}

    async def _write(self, socket: WebSocket, value: dict) -> None:
        """A slow recipient cannot hold the process's personal event listener indefinitely."""
        async with asyncio.timeout(2):
            await self.manager.send_json(socket, value)

    async def connect(self, socket: WebSocket) -> None:
        """Bind live reception before permitting a client's first reconciliation read."""
        identity = self.manager.identity_for(socket)
        if identity is None:
            return
        user = identity[0]
        async with self.lock:
            if user not in self.tasks:
                await self.adapter.prepare_subscription(user)
                entered = asyncio.Event()
                self.tasks[user] = start_shared_task(self._listen(user, entered))
                await entered.wait()
            if self.manager.identity_for(socket) != identity:
                if not self.sockets.get(user):
                    await self._release(user)
                return
            if user in self.failed_listeners or self.tasks[user].done():
                if not self.sockets.get(user):
                    await self._release(user)
                raise FanoutSubscriptionError("personal delivery is unavailable")
            self.sockets.setdefault(user, set()).add(socket)
            self.users[socket] = user
            self.revisions[socket] = OrderedDict()
            self.sequences[socket] = OrderedDict()
        await self._write(socket, {"type": "dm.ready.v1"})

    async def _listen(self, user: UUID, entered: asyncio.Event) -> None:
        """Validate broker data and retire sockets on a lost listener; MongoDB repairs loss."""
        entered.set()
        try:
            async for raw in self.adapter.subscribe(user):
                try:
                    event = DirectEvent.model_validate_json(raw)
                    await self.service.require_participant(user, event.message.conversation_id)
                    await asyncio.gather(
                        *(
                            self._deliver(socket, user, event)
                            for socket in tuple(self.sockets.get(user, ()))
                        )
                    )
                except (ValidationError, DirectError):
                    continue
            raise RuntimeError("personal listener ended")
        except asyncio.CancelledError:
            raise
        except Exception:
            # This is a process callback boundary. Never log broker bodies or text.
            self.failed_listeners.add(user)
            for socket in tuple(self.sockets.get(user, ())):
                with suppress(WebSocketDisconnect, RuntimeError, TimeoutError):
                    async with asyncio.timeout(2):
                        await socket.close(code=1013)

    async def _deliver(self, socket: WebSocket, user: UUID, event: DirectEvent) -> None:
        """Drop old revisions and signal creation gaps without pretending live is durable."""
        identity = self.manager.identity_for(socket)
        if identity is None or identity[0] != user or socket not in self.users:
            return
        message = event.message
        seen = self.revisions[socket]
        if seen.get(message.id, -1) >= message.revision:
            return
        cursors = self.sequences[socket]
        previous = cursors.get(message.conversation_id)
        try:
            if previous is not None and message.sequence > previous + 1:
                await self._write(
                    socket,
                    {
                        "type": "dm.recovery_required.v1",
                        "conversation_id": str(message.conversation_id),
                    },
                )
            await self._write(socket, event.model_dump(mode="json"))
        except (WebSocketDisconnect, RuntimeError, TimeoutError):
            with suppress(WebSocketDisconnect, RuntimeError, TimeoutError):
                async with asyncio.timeout(2):
                    await socket.close(code=1013)
            return
        self._remember(seen, message.id, message.revision)
        self._remember(cursors, message.conversation_id, max(previous or 0, message.sequence))

    @staticmethod
    def _remember(cache: OrderedDict, key, value) -> None:
        """Bound process memory; clients still deduplicate their durable loaded history."""
        cache[key] = value
        cache.move_to_end(key)
        if len(cache) > 512:
            cache.popitem(last=False)

    async def handle(self, socket: WebSocket, data: dict) -> None:
        """Validate untrusted commands before service policy, persistence and publication."""
        try:
            command_type = data.get("type")
            if command_type == "dm.send.v1":
                command = DirectSend.model_validate(data)
            elif command_type == "dm.edit.v1":
                command = DirectEdit.model_validate(data)
            elif command_type == "dm.delete.v1":
                command = DirectDelete.model_validate(data)
            else:
                raise DirectError("invalid_request")
            identity = self.manager.identity_for(socket)
            if identity is None:
                return
            if isinstance(command, DirectSend):
                message = await self.service.send(identity[0], command)
                ack = "dm.message_ack.v1"
            else:
                message = await self.service.mutate(identity[0], command)
                ack = (
                    "dm.message_edit_ack.v1"
                    if isinstance(command, DirectEdit)
                    else "dm.message_delete_ack.v1"
                )
            await self._publish(socket, identity, message, ack)
        except (ValidationError, DirectError, PyMongoError) as error:
            code = (
                error.code
                if isinstance(error, DirectError)
                else ("invalid_request" if isinstance(error, ValidationError) else "unavailable")
            )
            await self._write(socket, {"type": "dm.error.v1", "code": code})

    async def _publish(self, socket, identity, message, acknowledgement: str) -> None:
        """Publish committed state to both participants even when the sender has left.

        Broker failure is separate from durable acceptance. ACK write failure or
        revocation suppresses that socket's response without cancelling publication.
        Client retry of the same send can republish the same committed message.
        """
        disconnected = self.manager.identity_for(socket) != identity
        if not disconnected:
            try:
                await self._write(
                    socket, {"type": acknowledgement, "message": message.model_dump(mode="json")}
                )
            except (WebSocketDisconnect, RuntimeError, TimeoutError):
                disconnected = True
        event_type = "dm.message_created.v1"
        if message.deleted_at is not None:
            event_type = "dm.message_deleted.v1"
        elif message.revision:
            event_type = "dm.message_updated.v1"
        payload = DirectEvent(type=event_type, message=message).model_dump_json()
        results = await asyncio.gather(
            self.adapter.publish(message.author_id, payload),
            self.adapter.publish(message.recipient_id, payload),
            return_exceptions=True,
        )
        if any(isinstance(result, BaseException) for result in results) and not disconnected:
            await self._write(
                socket,
                {
                    "type": "dm.error.v1",
                    "code": "delivery_unavailable",
                    "message_id": str(message.id),
                },
            )
        if disconnected:
            raise WebSocketDisconnect(code=1006)

    async def _release(self, user: UUID) -> None:
        """Keep the task/resource handle until broker release succeeds so cleanup can retry."""
        task = self.tasks.get(user)
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        await self.adapter.release_subscription(user)
        self.tasks.pop(user, None)
        self.failed_listeners.discard(user)
        self.sockets.pop(user, None)

    async def disconnect(self, socket: WebSocket) -> None:
        """Release the final personal listener on disconnect or session revocation."""
        async with self.lock:
            user = self.users.get(socket)
            if user is None:
                return
            self.sockets[user].discard(socket)
            if not self.sockets[user]:
                await self._release(user)
            self.users.pop(socket, None)
            self.revisions.pop(socket, None)
            self.sequences.pop(socket, None)

    async def close(self) -> None:
        """Stop callbacks before the lifespan closes the personal broker connection."""
        try:
            for socket in tuple(self.users):
                await self.disconnect(socket)
            for user in tuple(self.tasks):
                await self._release(user)
        finally:
            await self.adapter.close()
