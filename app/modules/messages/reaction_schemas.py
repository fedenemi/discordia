"""Define Unicode reaction identities and public absolute-state results.

Reaction revisions are independent from content revisions and creation cursors.
Shared events identify the actor; personalized history alone uses reacted_by_me.
"""

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator

from app.modules.messages.emoji import canonical_emoji


class ReactionEmoji(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")
    kind: Literal["unicode"]
    value: str = Field(strict=True, min_length=1, max_length=64)

    @field_validator("value")
    @classmethod
    def canonical_value(cls, value: str) -> str:
        """Normalize only supported presentation variants, retaining tone and composition."""
        return canonical_emoji(value)


class ReactionSummary(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")
    emoji: ReactionEmoji
    count: int = Field(strict=True, ge=1)
    reacted_by_me: StrictBool


class ReactionCommand(BaseModel):
    """Carry a desired state, never a toggle or client-supplied user identity."""

    model_config = ConfigDict(frozen=True, extra="forbid")
    type: Literal["add_reaction", "remove_reaction"]
    request_id: UUID
    channel_id: UUID
    message_id: UUID
    emoji: ReactionEmoji


class ReactionState(BaseModel):
    """Report one emoji's absolute count and one actor's presence at a message revision.

    Receivers track count revisions per message/emoji and presence revisions per
    message/user/emoji. A newer event from another user cannot supersede own presence.
    """

    model_config = ConfigDict(frozen=True, extra="forbid")
    channel_id: UUID
    message_id: UUID
    sequence: int = Field(strict=True, ge=1)
    emoji: ReactionEmoji
    count: int = Field(strict=True, ge=0)
    user_id: UUID
    reacted_by_user: StrictBool
    reactions_revision: int = Field(strict=True, ge=0)


class ReactionUpdatedEvent(ReactionState):
    type: Literal["message_reaction_updated"] = "message_reaction_updated"


class ReactionAck(ReactionState):
    type: Literal["message_reaction_ack"] = "message_reaction_ack"
    request_id: UUID
