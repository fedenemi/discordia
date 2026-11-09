"""Authoritative channel mention request, target, and decision transport schemas.

This module defines the wire contract for internal mention evaluation between
Communications and Servers (DIS-366). Communications presents the author session
identity, server scope, channel scope, and requested mention targets. Servers
evaluates author sending authority, server-level mass-mention authority, channel
visibility, and recipient audiences in a single read-only snapshot.
"""

from typing import Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

MentionTargetKind = Literal["user", "role", "everyone"]
MentionDecision = Literal["allowed", "plain_text"]


class ChannelMentionTarget(BaseModel):
    """Represent one requested mention target inside a channel message.

    A user mention selects an individual community member who must have effective
    visibility in the text channel. A role mention addresses members assigned to
    that role with channel visibility. An everyone mention addresses all current
    channel members. User and role mentions require an explicit target UUID, whereas
    an everyone mention rejects any target identifier.
    """

    model_config = ConfigDict(extra="forbid")

    kind: MentionTargetKind
    target_id: UUID | None = None

    @model_validator(mode="after")
    def validate_target_id_for_kind(self) -> Self:
        """Enforce identifier requirements based on target granularity.

        Individual and role targets must provide a concrete UUID to identify the
        user or role. The everyone target addresses the entire channel audience
        and must not supply a target UUID.
        """
        if self.kind in ("user", "role") and self.target_id is None:
            raise ValueError(f"target_id is required when kind is '{self.kind}'")
        if self.kind == "everyone" and self.target_id is not None:
            raise ValueError("target_id must be omitted or null when kind is 'everyone'")
        return self


class ChannelMentionDecisionRequest(BaseModel):
    """Authoritative mention decision request from Communications.

    Receives the authenticated author user ID, server scope, channel scope,
    and between 1 and 20 requested mention targets. Targets are deduplicated
    preserving first-appearance order so redundant mentions do not consume
    quota or alter evaluation priority.
    """

    model_config = ConfigDict(extra="forbid")

    user_id: UUID
    server_id: UUID
    channel_id: UUID
    targets: list[ChannelMentionTarget] = Field(
        min_length=1,
        max_length=20,
        description="Between 1 and 20 mention targets to evaluate in the channel",
    )

    @model_validator(mode="after")
    def deduplicate_targets_preserving_order(self) -> Self:
        """Deduplicate targets preserving the first appearance of each key.

        A target is uniquely identified by its kind and target identifier pair.
        Subsequent duplicates in the payload are safely stripped so each distinct
        mention is evaluated once.
        """
        seen: set[tuple[str, UUID | None]] = set()
        deduped: list[ChannelMentionTarget] = []
        for target in self.targets:
            key = (target.kind, target.target_id)
            if key not in seen:
                seen.add(key)
                deduped.append(target)
        self.targets = deduped
        return self


class ChannelMentionTargetDecision(BaseModel):
    """Evaluation result for one mention target preserving its input structure.

    If the target is permissible, accessible, and within audience limits,
    the decision is 'allowed'. If the author lacks authority, the target does
    not exist or is inaccessible, or an audience expansion exceeds limits,
    the decision is 'plain_text' so the consumer renders it as raw text.
    """

    model_config = ConfigDict(extra="forbid")

    kind: MentionTargetKind
    target_id: UUID | None = None
    decision: MentionDecision


class ChannelMentionRecipient(BaseModel):
    """A visible recipient bound to the membership incarnation at message authorization.

    Consumers must retain this identity across delayed publication and redelivery;
    substituting a later membership could notify a user about a previous incarnation.
    """

    model_config = ConfigDict(frozen=True, extra="forbid")

    user_id: UUID
    membership_id: UUID


class ChannelMentionDecisionResponse(BaseModel):
    """Evaluated decisions and the source memberships of distinct visible recipients.

    Communications consumes this response to deliver highlighted notifications
    to the unique set of recipient users and format each mention occurrence
    as either an interactive highlight or plain text.
    """

    model_config = ConfigDict(extra="forbid")

    targets: list[ChannelMentionTargetDecision] = Field(
        description="One decision per requested target in deduplicated input order"
    )
    recipients: list[ChannelMentionRecipient] = Field(
        max_length=1000, description="Unique source memberships, sorted by recipient user UUID"
    )
