"""Mention token extraction, target deduplication, and intersection policy.

This module owns the channel mention grammar and editing invariants for
Communications (DIS-367). Mention tokens (<@UUID>, <@&UUID>, and @everyone)
are extracted from message content, deduplicated preserving first-appearance
order, and constrained to a strict ceiling of 20 distinct targets per message.
On edits, already approved mentions are intersected with tokens in the new
text inside the message mutation transaction; newly introduced or re-introduced
tokens are degraded to plain text.
"""

import re
from collections.abc import Sequence
from typing import Annotated, Any, Literal, Protocol, Self
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator, model_validator

from app.modules.messages.exceptions import MessageValidationError

MentionTargetKind = Literal["user", "role", "everyone"]
MentionDecision = Literal["allowed", "plain_text"]

MAX_DISTINCT_MENTION_TARGETS = 20
MAX_RECIPIENT_USER_IDS = 1000

# Canonical lowercase UUID pattern (36 chars)
_UUID_PATTERN = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"

# Regex matching user, role, and independent @everyone mention tokens.
# @everyone requires word boundaries and excludes email prefixes (correo@everyone)
# or repeated @ (@@everyone), as well as domain names (@everyone.com).
MENTION_TOKEN_REGEX = re.compile(
    rf"<@(?P<user_id>{_UUID_PATTERN})>"
    rf"|<@&(?P<role_id>{_UUID_PATTERN})>"
    rf"|(?<![\w@])(?P<everyone>@everyone)\b(?!\.[a-zA-Z])"
)


class MentionLimitExceededError(MessageValidationError):
    """Raised when a message contains more than 20 distinct mention targets."""


class MentionsUnavailableError(Exception):
    """Raised when Servers is unreachable or returns an unexpected/invalid response."""


class MentionsDeniedError(Exception):
    """Raised when Servers returns 404 {"allowed": false} indicating author cannot send."""


class MentionTarget(BaseModel):
    """Represent one requested mention target inside a channel message."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    kind: MentionTargetKind
    target_id: UUID | None = None

    @model_validator(mode="after")
    def validate_target_id_for_kind(self) -> Self:
        """Enforce identifier requirements based on target granularity."""
        if self.kind in ("user", "role") and self.target_id is None:
            raise ValueError(f"target_id is required when kind is '{self.kind}'")
        if self.kind == "everyone" and self.target_id is not None:
            raise ValueError("target_id must be omitted or null when kind is 'everyone'")
        return self


class MentionTargetDecision(BaseModel):
    """Represent evaluation result for one mention target."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    kind: MentionTargetKind
    target_id: UUID | None = None
    decision: MentionDecision

    @model_validator(mode="after")
    def validate_target_id_for_kind(self) -> Self:
        """Enforce identifier requirements based on target granularity."""
        if self.kind in ("user", "role") and self.target_id is None:
            raise ValueError(f"target_id is required when kind is '{self.kind}'")
        if self.kind == "everyone" and self.target_id is not None:
            raise ValueError("target_id must be omitted or null when kind is 'everyone'")
        return self


class MentionRecipient(BaseModel):
    """Preserve a Servers-authorized user and source membership without re-resolution.

    JSON strings must be canonical lowercase UUIDs. Internal BSON UUID values are
    accepted so the same validation applies at the HTTP, command and outbox boundaries.
    """

    model_config = ConfigDict(frozen=True, extra="forbid")
    user_id: UUID
    membership_id: UUID

    @field_validator("user_id", "membership_id", mode="before")
    @classmethod
    def canonical_identity(cls, value: object) -> UUID:
        """Reject alternate spellings instead of silently normalizing source identities."""
        if isinstance(value, UUID):
            return value
        if not isinstance(value, str) or str(UUID(value)) != value:
            raise ValueError("Recipient identity must be a canonical lowercase UUID")
        return UUID(value)


def _unique_recipient_identities(recipients: list[MentionRecipient]) -> list[MentionRecipient]:
    """Reject ambiguous audiences; one user and one membership may each occur only once."""
    if len({r.user_id for r in recipients}) != len(recipients):
        raise ValueError("Duplicate recipient user identity")
    if len({r.membership_id for r in recipients}) != len(recipients):
        raise ValueError("Duplicate recipient membership identity")
    return recipients


MentionRecipients = Annotated[
    list[MentionRecipient],
    Field(max_length=MAX_RECIPIENT_USER_IDS),
    AfterValidator(_unique_recipient_identities),
]


class ChannelMentionDecisionResult(BaseModel):
    """Evaluated decisions and source memberships captured by Servers in one snapshot."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    targets: list[MentionTargetDecision]
    recipients: MentionRecipients


class ChannelMentionDecisionsProvider(Protocol):
    """Authority contract for channel mention authorization and recipient expansion."""

    async def get_mention_decisions(
        self,
        user_id: UUID,
        server_id: UUID,
        channel_id: UUID,
        targets: list[MentionTarget],
    ) -> ChannelMentionDecisionResult:
        """Call Servers to evaluate author mention authority and channel visibility."""
        ...


def extract_mention_targets(content: str, *, enforce_limit: bool = True) -> list[MentionTarget]:
    """Extract, parse, and deduplicate mention targets preserving first appearance.

    Tokens recognized:
    - `<@UUID>`: individual user mention (canonical lowercase UUID).
    - `<@&UUID>`: role mention (canonical lowercase UUID).
    - `@everyone`: channel-wide mass mention (lowercase independent word).

    Malformed tokens remain plain text and are not extracted.
    If enforce_limit is True and content contains more than 20 distinct targets,
    raises `MentionLimitExceededError` before any persistence or external calls.
    """
    seen: set[tuple[str, UUID | None]] = set()
    targets: list[MentionTarget] = []

    for match in MENTION_TOKEN_REGEX.finditer(content):
        user_id_str = match.group("user_id")
        role_id_str = match.group("role_id")
        everyone_str = match.group("everyone")

        if user_id_str is not None:
            target = MentionTarget(kind="user", target_id=UUID(user_id_str))
        elif role_id_str is not None:
            target = MentionTarget(kind="role", target_id=UUID(role_id_str))
        elif everyone_str is not None:
            target = MentionTarget(kind="everyone", target_id=None)
        else:
            continue

        key = (target.kind, target.target_id)
        if key not in seen:
            seen.add(key)
            targets.append(target)
            if enforce_limit and len(targets) > MAX_DISTINCT_MENTION_TARGETS:
                raise MentionLimitExceededError(
                    f"Message exceeds maximum of {MAX_DISTINCT_MENTION_TARGETS} "
                    "distinct mention targets"
                )

    return targets


def intersect_mentions(
    approved_mentions: Sequence[dict[str, Any] | BaseModel],
    new_content: str,
) -> list[dict[str, Any]]:
    """Preserve only the intersection of previously approved mentions and new text tokens.

    When editing a message, adding or re-introducing a mention token degrades it to
    plain text. Only tokens that were already approved on the original message and
    are still present in the updated content are retained in `mentions`.
    The retained mentions preserve the appearance order of tokens in the new content.
    The 20-target limit is not enforced during editing.
    """
    approved_set: set[tuple[str, UUID | None]] = set()
    for item in approved_mentions:
        if isinstance(item, dict):
            kind = item.get("kind")
            raw_id = item.get("target_id")
        else:
            kind = getattr(item, "kind", None)
            raw_id = getattr(item, "target_id", None)
        target_id = UUID(str(raw_id)) if raw_id is not None else None
        if kind in ("user", "role", "everyone"):
            approved_set.add((kind, target_id))

    if not approved_set:
        return []

    new_targets = extract_mention_targets(new_content, enforce_limit=False)
    retained: list[dict[str, Any]] = []
    for target in new_targets:
        key = (target.kind, target.target_id)
        if key in approved_set:
            retained.append(
                {
                    "kind": target.kind,
                    "target_id": target.target_id,
                }
            )

    return retained
