"""Define complete channel-rule replacements with lossless optimistic revisions."""

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.modules.community.member_read_schemas import MemberReadVersion

ChannelPermission = Literal[
    "view_channels", "send_messages", "manage_messages", "add_reactions", "connect_voice", "speak"
]
CHANNEL_PERMISSIONS = (
    "view_channels",
    "send_messages",
    "manage_messages",
    "add_reactions",
    "connect_voice",
    "speak",
)


class ClearChannelRoleOverrideRequest(BaseModel):
    """Clear one pair only against the last observed complete channel revision."""

    model_config = ConfigDict(extra="forbid")
    version: MemberReadVersion


class ReplaceChannelRoleOverrideRequest(ClearChannelRoleOverrideRequest):
    """Replace disjoint sets; omitted permissions inherit the server grants.

    Both arrays are required so a partial client draft cannot silently erase its
    other half. Duplicate names have set semantics, as with server role grants.
    Validation never admits server administration capabilities into channel rules.
    """

    allow: list[ChannelPermission] = Field(max_length=100)
    deny: list[ChannelPermission] = Field(max_length=100)

    @model_validator(mode="after")
    def disjoint_sets(self):
        """Reject contradictory effects before application authorization or writes."""
        if set(self.allow) & set(self.deny):
            raise ValueError("Channel allow and deny must be disjoint")
        self.allow = sorted(set(self.allow))
        self.deny = sorted(set(self.deny))
        return self


class ChannelRoleOverrideResponse(BaseModel):
    """Expose one pair plus independent channel-edit and server-access revisions."""

    model_config = ConfigDict(extra="forbid")
    server_id: UUID
    channel_id: UUID
    role_id: UUID
    allow: list[ChannelPermission]
    deny: list[ChannelPermission]
    version: MemberReadVersion
    access_version: MemberReadVersion
