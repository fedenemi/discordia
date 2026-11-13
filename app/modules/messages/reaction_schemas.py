"""Define reaction identities and public absolute-state results.

Two identity kinds exist. A Unicode reaction is a canonical emoji sequence that
Communications validates locally. A custom reaction names a server emoji owned by
Servers: commands carry only its UUID because Servers is the catalog authority,
while results also carry the immutable name captured when the reaction was added,
so history and events still render after Servers deletes that emoji.

Reaction revisions are independent from content revisions and creation cursors.
Shared events identify the actor; personalized history alone uses reacted_by_me.
"""

from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator

from app.integrations.schemas import CUSTOM_EMOJI_NAME_PATTERN
from app.modules.messages.emoji import canonical_emoji

CUSTOM_EMOJI_KEY_PREFIX = "custom:"


class UnicodeReactionEmoji(BaseModel):
    """Identify a standard emoji by its fully-qualified Unicode spelling."""

    model_config = ConfigDict(frozen=True, extra="forbid")
    kind: Literal["unicode"]
    value: str = Field(strict=True, min_length=1, max_length=64)

    @field_validator("value")
    @classmethod
    def canonical_value(cls, value: str) -> str:
        """Normalize only supported presentation variants, retaining tone and composition."""
        return canonical_emoji(value)

    @property
    def key(self) -> str:
        """Return the persisted membership key, which is the canonical spelling itself."""
        return self.value


class CustomReactionEmojiRef(BaseModel):
    """Reference a server custom emoji in a command by its Servers-issued UUID only.

    Clients cannot supply a display name: the stored name always comes from Servers'
    emoji decision, so a client cannot attach misleading text to someone's emoji.
    """

    model_config = ConfigDict(frozen=True, extra="forbid")
    kind: Literal["custom"]
    id: UUID

    @property
    def key(self) -> str:
        """Return the persisted key; the canonical UUID text keeps one identity per emoji."""
        return f"{CUSTOM_EMOJI_KEY_PREFIX}{self.id}"


class CustomReactionEmoji(CustomReactionEmojiRef):
    """Describe a custom reaction in results with its immutable, Servers-supplied name."""

    name: str = Field(strict=True, pattern=CUSTOM_EMOJI_NAME_PATTERN)


CommandEmoji = Annotated[UnicodeReactionEmoji | CustomReactionEmojiRef, Field(discriminator="kind")]
ResultEmoji = Annotated[UnicodeReactionEmoji | CustomReactionEmoji, Field(discriminator="kind")]


class ReactionSummary(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")
    emoji: ResultEmoji
    count: int = Field(strict=True, ge=1)
    reacted_by_me: StrictBool


class ReactionCommand(BaseModel):
    """Carry a desired state, never a toggle or client-supplied user identity."""

    model_config = ConfigDict(frozen=True, extra="forbid")
    type: Literal["add_reaction", "remove_reaction"]
    request_id: UUID
    channel_id: UUID
    message_id: UUID
    emoji: CommandEmoji


class ReactionState(BaseModel):
    """Report one emoji's absolute count and one actor's presence at a message revision.

    Receivers track count revisions per message/emoji and presence revisions per
    message/user/emoji. A newer event from another user cannot supersede own presence.
    Custom emojis are keyed by kind and ID; the name is display data only.
    """

    model_config = ConfigDict(frozen=True, extra="forbid")
    channel_id: UUID
    message_id: UUID
    sequence: int = Field(strict=True, ge=1)
    emoji: ResultEmoji
    count: int = Field(strict=True, ge=0)
    user_id: UUID
    reacted_by_user: StrictBool
    reactions_revision: int = Field(strict=True, ge=0)


class ReactionUpdatedEvent(ReactionState):
    type: Literal["message_reaction_updated"] = "message_reaction_updated"


class ReactionAck(ReactionState):
    type: Literal["message_reaction_ack"] = "message_reaction_ack"
    request_id: UUID
