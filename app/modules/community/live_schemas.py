"""Transport shapes for the internal live-update decisions Communications requests.

These bodies cross a service boundary guarded by the runtime service credential.
They carry identifiers and revisions only; no server, channel, role or member data.
The wire contract is ``discordia-infra/docs/contracts/realtime-gateway-v1.md``.
"""

from typing import Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.modules.community.member_read_schemas import MemberReadVersion

LivePermission = Literal[
    "administrator",
    "ban_members",
    "create_invites",
    "manage_channels",
    "manage_emojis",
    "manage_messages",
    "manage_roles",
    "view_channels",
]


class UserServerScopesRequest(BaseModel):
    """Name the Gateway-trusted user whose session socket is identifying."""

    model_config = ConfigDict(extra="forbid")
    user_id: UUID


class UserServerScope(BaseModel):
    """One active membership and the server's current live sequence."""

    server_id: UUID
    membership_id: UUID
    live_seq: MemberReadVersion


class UserServerScopesResponse(BaseModel):
    servers: list[UserServerScope]


class ServerAudienceDecisionRequest(BaseModel):
    """Ask which connected members may receive one permission or channel event.

    Exactly one selector is required so a missing field can never widen an
    administrative event to every candidate. The candidate bound keeps the
    decision one bounded statement; Communications batches larger audiences.
    """

    model_config = ConfigDict(extra="forbid")
    server_id: UUID
    user_ids: list[UUID] = Field(min_length=1, max_length=500)
    permission: LivePermission | None = None
    channel_id: UUID | None = None

    @model_validator(mode="after")
    def exactly_one_selector(self) -> Self:
        if (self.permission is None) == (self.channel_id is None):
            raise ValueError("Provide exactly one of permission or channel_id")
        return self


class ServerAudienceDecisionResponse(BaseModel):
    allowed_user_ids: list[UUID]
