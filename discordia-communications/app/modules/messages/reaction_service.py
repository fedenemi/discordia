"""Authorize desired reaction state before crossing the MongoDB persistence boundary.

Servers is the current permission authority. Removing one's own reaction requires
current text visibility even after its add grant is lost. Transport identity always
comes from the handshake; publication happens only after this service commits.

Custom server emojis add one Servers availability decision when adding, scoped to the
server returned by the add_reactions admission. Removal never asks for it, so a
member can still remove a reaction whose emoji Servers has since deleted.
"""

from typing import Protocol
from uuid import UUID

from app.integrations.channel_access import ChannelAccessVerifier
from app.modules.messages.exceptions import MessageAccessDeniedError, MessageNotFoundError
from app.modules.messages.reaction_schemas import ReactionCommand, ReactionState


class ReactionUnavailable(RuntimeError):
    """The bounded storage operation could not produce a confirmed result."""


class ReactionSuspended(MessageAccessDeniedError):
    """A local suspension superseded the awaited Servers grant before persistence."""

    def __init__(self, server_id: UUID) -> None:
        super().__init__("Server is suspended")
        self.server_id = server_id


class ReactionAccessGuard(Protocol):
    """Use the existing process suspension fence without depending on socket internals."""

    async def observe_server_access_grant(self, server_id: UUID, access_version: int) -> None:
        """Allow only a strictly newer positive decision to reconcile local suspension."""
        ...

    def server_is_suspended(self, server_id: UUID) -> bool:
        """Check the local fence immediately before entering reaction persistence."""
        ...


class ReactionWriter(Protocol):
    """Persist an authorized desired state atomically with its reaction revision.

    ``custom_name`` is the Servers-confirmed name for a custom add and None otherwise;
    a custom removal resolves its display name from the stored memberships.
    """

    async def mutate(
        self,
        command: ReactionCommand,
        user_id: UUID,
        server_id: UUID,
        custom_name: str | None,
    ) -> ReactionState: ...


class ReactionService:
    """Keep authorization policy independent from sockets and MongoDB details."""

    def __init__(
        self, writer: ReactionWriter, verifier: ChannelAccessVerifier, guard: ReactionAccessGuard
    ) -> None:
        self._writer = writer
        self._verifier = verifier
        self._guard = guard

    async def execute(self, command: ReactionCommand, user_id: UUID) -> ReactionState:
        """Require current authority, then persist only that user's requested state.

        The authorization snapshot is not a cross-database lease. Local MongoDB
        fences additionally serialize against message, channel and server deletion.
        After the awaited grant, reconcile its version with the process suspension
        fence. An equal/older answer cannot undo a suspension observed in flight.
        """
        admission = await self._verifier.resolve_reaction_admission(
            user_id, command.channel_id, adding=command.type == "add_reaction"
        )
        if admission is None or admission.server_id is None or admission.access_version is None:
            raise MessageAccessDeniedError("Access denied to channel")
        await self._guard.observe_server_access_grant(admission.server_id, admission.access_version)
        custom_name = await self._custom_name(command, admission.server_id)
        if self._guard.server_is_suspended(admission.server_id):
            raise ReactionSuspended(admission.server_id)
        return await self._writer.mutate(command, user_id, admission.server_id, custom_name)

    async def _custom_name(self, command: ReactionCommand, server_id: UUID) -> str | None:
        """Confirm a newly used custom emoji belongs to the admitted server.

        Only adds ask: Servers' answer is an availability snapshot for this server, and
        the actor's authority already came from add_reactions. Asking after the grant
        keeps the suspension check last, so a suspension observed while waiting still
        blocks persistence. A missing, deleted or foreign emoji is reported as
        not_found; an unavailable provider propagates and fails closed.
        """
        if command.type != "add_reaction" or command.emoji.kind != "custom":
            return None
        name = await self._verifier.resolve_custom_emoji(server_id, command.emoji.id)
        if name is None:
            raise MessageNotFoundError("Custom emoji not found")
        return name
