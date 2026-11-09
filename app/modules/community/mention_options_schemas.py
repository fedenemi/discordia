"""Minimal selector contract for clients consuming Servers through Gateway.

User options deliberately contain no profile data: App enriches their references
through its existing Users reader. The cursor carries only a scoped ordering
position and never replaces current channel authorization.
"""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

MentionOptionKind = Literal["user", "role"]


class MentionOptionsQuery(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: MentionOptionKind
    limit: int = Field(default=50, ge=1, le=50)
    cursor: str | None = Field(default=None, min_length=1, max_length=1024)


class UserMentionOption(BaseModel):
    kind: Literal["user"] = "user"
    target_id: UUID


class RoleMentionOption(BaseModel):
    kind: Literal["role"] = "role"
    target_id: UUID
    name: str


class MentionOptionsPage(BaseModel):
    options: list[Annotated[UserMentionOption | RoleMentionOption, Field(discriminator="kind")]]
    next_cursor: str | None
    can_mention_everyone: bool


class MentionOptionsCursor(BaseModel):
    """Bind a keyset position to one channel and the actor's membership incarnation.

    Ordering values are copied into the cursor so deleting an anchor does not
    require looking up a removed row. Pages remain current observations; no
    snapshot, role order, or permission lease survives between HTTP requests.
    """

    model_config = ConfigDict(extra="forbid")

    version: Literal[1] = 1
    kind: MentionOptionKind
    server_id: UUID
    channel_id: UUID
    actor_membership_id: UUID
    anchor_id: UUID
    joined_at: datetime | None = None
    hierarchy_position: int | None = Field(default=None, ge=0)
