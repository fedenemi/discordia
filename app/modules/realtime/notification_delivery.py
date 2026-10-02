"""Serialize bounded notification controls onto one authenticated WebSocket.

This module owns one socket subscription's delivery counter, invalidation coalescing,
receipt-ACK barrier, source heartbeat, and slow-client deadline. It shares the manager's
socket write lock with chat so a notification task cannot interleave JSON frames with
message recovery or acknowledgements. The snapshot remains the unread authority; these
frames only mark scopes dirty or require a bounded client reconciliation.
"""

from __future__ import annotations

import asyncio
from contextlib import suppress
from uuid import UUID

_MAX_PENDING_SCOPES = 64
_MAX_RECOVERY_SCOPES = 100
_STATE_WRITE_SECONDS = 4.0
_RECOVERY_ACK_SECONDS = 4.0
_HEARTBEAT_SECONDS = 2.0
_SOURCE_STALE_SECONDS = 4.0


class NotificationDelivery:
    """Own one socket's bounded, ordered notification writer and heartbeat.

    The writer coalesces scopes before socket I/O and reserves one recovery slot so a
    slow client cannot accumulate an unbounded event backlog. A recovery frame pauses
    later state controls until receipt ACK; that ACK is only transport receipt, so the
    client still owns the authoritative snapshot sweep. A missed write or ACK closes
    the socket and forces the normal authenticated baseline on reconnect.
    """

    def __init__(
        self,
        socket: object,
        subscription_id: UUID,
        server_ids: set[UUID],
        *,
        write_lock: asyncio.Lock,
    ) -> None:
        self.socket = socket
        self.subscription_id = subscription_id
        self.server_ids = set(server_ids)
        self._write_lock = write_lock
        self._pending_invalidations: dict[UUID, None] = {}
        self._pending_state_kinds: dict[UUID, str] = {}
        self._deferred_dirty: set[UUID] = set()
        self._deferred_revoked: set[UUID] = set()
        self._deferred_recovery: tuple[set[UUID] | None, str] | None = None
        self._pending_recovery: tuple[set[UUID] | None, str] | None = None
        self._state_sequence = 0
        self._last_ack_sequence = 0
        self._awaiting_receipt: int | None = None
        self._ack_task: asyncio.Task[None] | None = None
        self._writer_task: asyncio.Task[None] | None = None
        self._heartbeat_task: asyncio.Task[None] | None = None
        self._wake_writer = asyncio.Event()
        self._recovery_written = asyncio.Event()
        self._recovery_written.set()
        self._closed = False
        self._started = False
        self._checkpoint: dict[str, object] | None = None
        self._checkpoint_sequences: dict[UUID, int] = {}
        self._last_checkpoint_at: float | None = None
        self._source_incident = False
        self._stale_incident = False
        self._degraded_reasons: set[str] = set()

    async def start(self) -> None:
        """Start the one state writer and source heartbeat timer for this socket."""
        if self._started or self._closed:
            return
        self._started = True
        self._writer_task = asyncio.create_task(self._writer_loop())
        self._heartbeat_task = asyncio.create_task(self._heartbeat_loop())

    async def invalidate(self, server_id: UUID) -> None:
        """Register a generic dirty-scope control without storing event history."""
        if self._closed or server_id not in self.server_ids:
            return
        if self._awaiting_receipt is not None:
            self._deferred_dirty.add(server_id)
            return
        if server_id not in self._pending_invalidations:
            if len(self._pending_invalidations) >= _MAX_PENDING_SCOPES:
                self._pending_invalidations.clear()
                self._queue_recovery(None, "overflow")
                return
            self._pending_invalidations[server_id] = None
        self._wake_writer.set()

    async def revoke(self, server_id: UUID) -> None:
        """Queue removal of a scope after Servers confirms current access loss."""
        if self._closed or server_id not in self.server_ids:
            return
        self.server_ids.discard(server_id)
        if self._awaiting_receipt is not None:
            self._deferred_dirty.discard(server_id)
            self._deferred_revoked.add(server_id)
            return
        await self._register_state_change("scope_revoked", server_id)

    def add_scope(self, server_id: UUID) -> None:
        """Admit a freshly reauthorized scope and cancel any unsent revocation."""
        if self._closed:
            return
        self.server_ids.add(server_id)
        self._deferred_revoked.discard(server_id)
        if self._pending_state_kinds.get(server_id) == "scope_revoked":
            self._pending_state_kinds.pop(server_id, None)
            self._pending_invalidations.pop(server_id, None)
        self._wake_writer.set()

    def drop_scope(self, server_id: UUID) -> None:
        """Forget a client-requested unsubscribe without emitting a revocation frame."""
        self.server_ids.discard(server_id)
        self._pending_invalidations.pop(server_id, None)
        self._pending_state_kinds.pop(server_id, None)
        self._deferred_dirty.discard(server_id)
        self._deferred_revoked.discard(server_id)

    async def _register_state_change(self, kind: str, server_id: UUID) -> None:
        """Reserve a state control and apply the same bounded overflow policy."""
        if kind == "scope_revoked":
            if self._awaiting_receipt is not None:
                self._deferred_revoked.add(server_id)
                return
            self._pending_invalidations.pop(server_id, None)
            self._pending_invalidations[server_id] = None
            self._pending_state_kinds[server_id] = kind
            if len(self._pending_invalidations) > _MAX_PENDING_SCOPES:
                self._pending_invalidations.clear()
                self._pending_state_kinds.clear()
                self._queue_recovery(None, "overflow")
                return
            self._wake_writer.set()

    async def recover(self, server_ids: set[UUID] | None, *, reason: str) -> None:
        """Register one reserved scoped or all-scope reconciliation control.

        Before the reserved slot is written, repeated failures merge into its bounded
        server list and promote to ``all`` above the protocol's 100-ID frame limit.
        While a recovery awaits receipt ACK, later ordinary changes are coalesced, but
        another recovery keeps its own ACK barrier and is emitted before those changes.
        """
        if self._closed:
            return
        selected = None if server_ids is None else set(server_ids) & self.server_ids
        if selected == set():
            return
        if self._awaiting_receipt is not None:
            self._deferred_recovery = self._merge_recovery(
                self._deferred_recovery, selected, reason
            )
            return
        self._queue_recovery(selected, reason)

    @staticmethod
    def _merge_recovery(
        current: tuple[set[UUID] | None, str] | None,
        server_ids: set[UUID] | None,
        reason: str,
    ) -> tuple[set[UUID] | None, str]:
        """Merge recovery scopes while preserving one reserved, bounded barrier."""
        if current is None:
            return (None if server_ids is None else set(server_ids), reason)
        current_ids, current_reason = current
        if current_ids is None or server_ids is None:
            merged = None
        else:
            merged = current_ids | server_ids
            if len(merged) > _MAX_RECOVERY_SCOPES:
                merged = None
        return merged, current_reason

    def _queue_recovery(self, server_ids: set[UUID] | None, reason: str) -> None:
        """Merge an unsent recovery into the single reserved control slot."""
        self._pending_recovery = self._merge_recovery(self._pending_recovery, server_ids, reason)
        self._recovery_written.clear()
        self._wake_writer.set()

    async def checkpoint(self, event: dict[str, object]) -> None:
        """Record the latest source checkpoint and open/close one false interval.

        A false checkpoint starts one initial all-scope recovery. Repeated false
        heartbeats are health evidence, not new recovery commands; the first caught-up
        checkpoint adds one final barrier for changes committed during the first pass.
        No heartbeat is emitted before the source has supplied its first checkpoint.
        """
        payload = event["payload"]
        epoch = UUID(str(payload["publisher_epoch"]))
        sequence = int(str(payload["heartbeat_seq"]))
        prior = self._checkpoint_sequences.get(epoch, 0)
        if sequence <= prior:
            return
        self._checkpoint_sequences[epoch] = sequence
        self._checkpoint = {
            "epoch": epoch,
            "sequence": sequence,
            "caught_up": payload["caught_up"],
        }
        self._last_checkpoint_at = asyncio.get_running_loop().time()
        self._stale_incident = False
        self._set_degraded("publisher_stale", False)
        if payload["caught_up"] is False:
            if not self._source_incident:
                self._source_incident = True
                await self.recover(None, reason="source_gap")
        elif self._source_incident:
            self._source_incident = False
            await self.recover(None, reason="source_gap")

    def set_degraded(self, reason: str, degraded: bool) -> None:
        """Reflect local provider or queue incidents in socket heartbeat health."""
        self._set_degraded(reason, degraded)

    def _set_degraded(self, reason: str, degraded: bool) -> None:
        """Update one named local health condition without disturbing other causes."""
        if degraded:
            self._degraded_reasons.add(reason)
        else:
            self._degraded_reasons.discard(reason)

    async def ack(self, control: dict[str, object]) -> None:
        """Validate this socket's receipt before releasing its notification writer.

        The subscription id binds both counters to this delivery instance. A client
        cannot acknowledge a state sequence or publisher heartbeat that has not been
        issued; repeated or older receipts are harmless. A receipt at the recovery
        sequence cancels only the transport deadline and releases deferred controls.
        It does not mean the client's authoritative unread snapshot has completed.
        """
        if control.get("subscription_id") != str(self.subscription_id):
            raise ValueError("acknowledgement belongs to another subscription")
        sequence = int(str(control["delivery_seq"]))
        if sequence > self._state_sequence:
            raise ValueError("acknowledgement is ahead of issued controls")
        if "publisher_epoch" in control:
            epoch = UUID(str(control["publisher_epoch"]))
            heartbeat = int(str(control["heartbeat_seq"]))
            if heartbeat > self._checkpoint_sequences.get(epoch, 0):
                raise ValueError("heartbeat acknowledgement is ahead of the source")
        self._last_ack_sequence = max(self._last_ack_sequence, sequence)
        if self._awaiting_receipt is not None and sequence >= self._awaiting_receipt:
            self._awaiting_receipt = None
            if self._ack_task is not None:
                self._ack_task.cancel()
                self._ack_task = None
            if self._deferred_recovery is not None:
                self._queue_recovery(*self._deferred_recovery)
                self._deferred_recovery = None
            self._drain_deferred()
            self._wake_writer.set()

    def _drain_deferred(self) -> None:
        """Move bounded changes collected during a receipt barrier back to the writer."""
        for server_id in self._deferred_dirty:
            if server_id in self.server_ids:
                self._pending_invalidations.setdefault(server_id, None)
        self._deferred_dirty.clear()
        for server_id in self._deferred_revoked:
            self._pending_invalidations[server_id] = None
            self._pending_state_kinds[server_id] = "scope_revoked"
        self._deferred_revoked.clear()
        if len(self._pending_invalidations) > _MAX_PENDING_SCOPES:
            self._pending_invalidations.clear()
            self._queue_recovery(None, "overflow")

    async def _writer_loop(self) -> None:
        """Write reserved recovery first, then each coalesced scope in FIFO order."""
        try:
            while not self._closed:
                await self._wake_writer.wait()
                while not self._closed and self._awaiting_receipt is None:
                    if self._pending_recovery is not None:
                        recovery = self._pending_recovery
                        self._pending_recovery = None
                        await self._write_recovery(*recovery)
                        continue
                    if self._pending_invalidations:
                        server_id = next(iter(self._pending_invalidations))
                        del self._pending_invalidations[server_id]
                        kind = self._pending_state_kinds.pop(server_id, "invalidate")
                        await self._write_state(
                            {"type": f"notification.{kind}.v1", "server_id": str(server_id)}
                        )
                        continue
                    self._wake_writer.clear()
                    break
                if self._awaiting_receipt is not None:
                    self._wake_writer.clear()
        except asyncio.CancelledError:
            raise

    async def _write_recovery(self, server_ids: set[UUID] | None, reason: str) -> None:
        """Send recovery through the reserved slot and start its four-second ACK timer."""
        frame: dict[str, object] = {
            "type": "notification.recovery_required.v1",
            "subscription_id": str(self.subscription_id),
            "reason": reason,
        }
        if server_ids is None:
            frame["all"] = True
        else:
            frame["server_ids"] = [str(value) for value in sorted(server_ids, key=str)]
        self._state_sequence += 1
        frame["delivery_seq"] = str(self._state_sequence)
        self._awaiting_receipt = self._state_sequence
        self._deferred_dirty.update(self._pending_invalidations)
        self._deferred_revoked.update(
            server_id
            for server_id, kind in self._pending_state_kinds.items()
            if kind == "scope_revoked"
        )
        self._pending_invalidations.clear()
        self._pending_state_kinds.clear()
        if await self._write_frame(frame):
            self._recovery_written.set()
            self._ack_task = asyncio.create_task(self._receipt_deadline(self._state_sequence))
        else:
            self._recovery_written.set()

    async def _write_state(self, frame: dict[str, object]) -> None:
        """Assign a positive per-subscription sequence only to state controls."""
        self._state_sequence += 1
        frame["subscription_id"] = str(self.subscription_id)
        frame["delivery_seq"] = str(self._state_sequence)
        await self._write_frame(frame)

    async def _write_frame(self, frame: dict[str, object]) -> bool:
        """Serialize one bounded write and close on socket failure or four-second stall."""
        try:
            async with asyncio.timeout(_STATE_WRITE_SECONDS):
                async with self._write_lock:
                    await self.socket.send_json(frame)
            return True
        except asyncio.CancelledError:
            raise
        except Exception:
            await self._close_socket()
            return False

    async def _receipt_deadline(self, sequence: int) -> None:
        """Close a slow client that does not receipt-ACK a recovery control in time."""
        try:
            await asyncio.sleep(_RECOVERY_ACK_SECONDS)
            if self._awaiting_receipt == sequence:
                await self._close_socket()
        except asyncio.CancelledError:
            raise

    async def _heartbeat_loop(self) -> None:
        """Forward source freshness every two seconds without advancing delivery_seq."""
        try:
            while not self._closed:
                await asyncio.sleep(_HEARTBEAT_SECONDS)
                if self._closed or self._checkpoint is None:
                    continue
                age = asyncio.get_running_loop().time() - (self._last_checkpoint_at or 0.0)
                if age > _SOURCE_STALE_SECONDS and not self._stale_incident:
                    self._stale_incident = True
                    self._set_degraded("publisher_stale", True)
                    await self.recover(None, reason="publisher_stale")
                    await self._recovery_written.wait()
                await self._write_heartbeat(age)
        except asyncio.CancelledError:
            raise

    async def _write_heartbeat(self, checkpoint_age: float) -> None:
        """Report source and local delivery health without claiming unread state."""
        if self._checkpoint is None or self._closed:
            return
        healthy = (
            self._checkpoint["caught_up"] is True
            and checkpoint_age <= _SOURCE_STALE_SECONDS
            and self._awaiting_receipt is None
            and not self._degraded_reasons
        )
        frame = {
            "type": "notification.heartbeat.v1",
            "subscription_id": str(self.subscription_id),
            "publisher_epoch": str(self._checkpoint["epoch"]),
            "heartbeat_seq": str(self._checkpoint["sequence"]),
            "delivery_seq": str(self._state_sequence),
            "healthy": healthy,
        }
        await self._write_frame(frame)

    async def _close_socket(self) -> None:
        """Stop both writers before closing a socket that cannot preserve ordering."""
        if self._closed:
            return
        self._closed = True
        self._wake_writer.set()
        self._recovery_written.set()
        current = asyncio.current_task()
        tasks = [
            task
            for task in (self._writer_task, self._heartbeat_task, self._ack_task)
            if task is not None and task is not current
        ]
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        with suppress(Exception):
            await self.socket.close(code=1013)

    async def close(self) -> None:
        """Cancel and await socket-owned tasks before manager or broker teardown."""
        if self._closed:
            return
        self._closed = True
        self._wake_writer.set()
        self._recovery_written.set()
        current = asyncio.current_task()
        tasks = [
            task
            for task in (self._writer_task, self._heartbeat_task, self._ack_task)
            if task is not None and task is not current
        ]
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
