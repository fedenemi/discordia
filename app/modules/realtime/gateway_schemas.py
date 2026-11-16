"""Strict shapes for owner live events and the membership facts that scope them.

The owning service decides what ``data`` contains; Communications validates only
the routing fields it acts on and forwards ``data`` unchanged. Unknown audience
kinds or extra routing fields are rejected so a newer owner contract can never
be relayed under rules this process does not implement.
"""

from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

LiveSequence = Annotated[str, Field(pattern=r"^[1-9][0-9]{0,18}$")]
EventName = Annotated[str, Field(pattern=r"^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){1,4}$")]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ServerMembersAudience(_Strict):
    kind: Literal["server_members"]


class ServerPermissionAudience(_Strict):
    kind: Literal["server_permission"]
    permission: Annotated[str, Field(pattern=r"^[a-z_]{1,32}$")]


class ChannelViewersAudience(_Strict):
    kind: Literal["channel_viewers"]
    channel_id: UUID


class UsersAudience(_Strict):
    kind: Literal["users"]
    user_ids: list[UUID] = Field(min_length=1, max_length=20)


class StaffAudience(_Strict):
    kind: Literal["staff"]


class EveryoneAudience(_Strict):
    kind: Literal["everyone"]


Audience = Annotated[
    ServerMembersAudience
    | ServerPermissionAudience
    | ChannelViewersAudience
    | UsersAudience
    | StaffAudience
    | EveryoneAudience,
    Field(discriminator="kind"),
]


class LiveDispatchPayload(_Strict):
    """Routing fields plus the opaque client object (``None`` requests a resync)."""

    audience: Audience
    event: EventName
    server_id: UUID | None = None
    seq: LiveSequence | None = None
    data: dict[str, Any] | None


class LiveDispatchEnvelope(BaseModel):
    """The shared four-field event envelope; only ``payload`` is acted upon."""

    model_config = ConfigDict(extra="ignore")
    payload: LiveDispatchPayload


class MembershipChangedPayload(BaseModel):
    """The membership facts that add or retire a server scope on local sockets."""

    model_config = ConfigDict(extra="ignore")
    server_id: UUID
    user_id: UUID
    membership_id: UUID
    present: bool


class MembershipChangedEnvelope(BaseModel):
    model_config = ConfigDict(extra="ignore")
    payload: MembershipChangedPayload
