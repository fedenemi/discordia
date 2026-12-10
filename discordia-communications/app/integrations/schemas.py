"""Schemas for external integration request, response, and event contracts."""

from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictInt,
    field_validator,
)


def _parse_canonical_uuid(value: object) -> UUID:
    """Accept only the canonical UUID spelling used by versioned broker contracts."""
    if not isinstance(value, str):
        raise ValueError("UUID must be a string")
    try:
        parsed = UUID(value)
    except ValueError as exc:
        raise ValueError("UUID must be valid") from exc
    if str(parsed) != value:
        raise ValueError("UUID must be canonical")
    return parsed


class RolePermissionsChangedPayload(BaseModel):
    """Select a server-wide refresh without deriving any user's permission result.

    Role producers deliberately omit recipients. Each local watcher rechecks its
    membership and reads navigation from Servers; the revision only coalesces
    duplicate or delayed invalidations. It is never an authorization lease.
    """

    model_config = ConfigDict(extra="ignore")
    server_id: UUID
    access_version: StrictInt = Field(gt=0, le=9223372036854775807)
    actor_id: UUID
    changed_at: AwareDatetime
    _canonical_server_id = field_validator("server_id", mode="before")(_parse_canonical_uuid)
    _canonical_actor_id = field_validator("actor_id", mode="before")(_parse_canonical_uuid)


class PermissionsChangedPayload(BaseModel):
    """Describe a Servers invalidation without granting Communications access.

    Communications uses the facts only to select local voice participants for a
    fresh Servers decision.  The version and deadline describe a committed change,
    but duplicate, delayed, and expiry events cannot become an authorization cache.
    """

    model_config = ConfigDict(extra="forbid")

    server_id: UUID
    user_id: UUID
    membership_id: UUID
    access_version: StrictInt = Field(gt=0, le=9223372036854775807)
    permissions: list[Literal["send_messages", "speak"]]
    restricted: StrictBool
    effective_until: AwareDatetime | None = None
    actor_id: UUID
    changed_at: AwareDatetime

    _canonical_server_id = field_validator("server_id", mode="before")(_parse_canonical_uuid)
    _canonical_user_id = field_validator("user_id", mode="before")(_parse_canonical_uuid)
    _canonical_membership_id = field_validator("membership_id", mode="before")(
        _parse_canonical_uuid
    )
    _canonical_actor_id = field_validator("actor_id", mode="before")(_parse_canonical_uuid)

    @field_validator("permissions")
    @classmethod
    def _require_mute_permissions(cls, permissions: list[str]) -> list[str]:
        """Require the fixed DIS-216 invalidation scope, not a partial policy claim."""
        if len(permissions) != 2 or set(permissions) != {"send_messages", "speak"}:
            raise ValueError("permissions must contain send_messages and speak")
        return permissions


class PermissionsChangedEventEnvelope(BaseModel):
    """Validate role and mute hints before navigation or mute voice revalidation.

    The broker may duplicate or reorder messages.  Validation consumes poison data,
    and a valid event still prompts a current Servers query rather than authorizing
    from its payload.
    """

    model_config = ConfigDict(extra="forbid")

    id: UUID
    type: Literal["servers.permissions_changed.v1"]
    occurred_at: AwareDatetime
    payload: PermissionsChangedPayload | RolePermissionsChangedPayload

    @field_validator("payload", mode="before")
    @classmethod
    def _select_permission_payload(cls, value: object) -> object:
        """Never let a malformed mute fall through to the smaller role contract."""
        if isinstance(value, dict):
            mute_fields = {
                "user_id",
                "membership_id",
                "permissions",
                "restricted",
                "effective_until",
            }
            schema = (
                PermissionsChangedPayload
                if mute_fields & value.keys()
                else RolePermissionsChangedPayload
            )
            return schema.model_validate(value)
        return value

    _canonical_id = field_validator("id", mode="before")(_parse_canonical_uuid)


class ChannelAccessDecisionRequest(BaseModel):
    """Payload sent to Servers for a current channel permission decision."""

    user_id: UUID
    channel_id: UUID
    server_id: UUID | None = None
    permission: str | None = None


CUSTOM_EMOJI_NAME_PATTERN = r"^[A-Za-z0-9_]{2,32}$"


class CustomEmojiDecision(BaseModel):
    """Accept only Servers' exact positive answer for one custom emoji's availability.

    The decision says the emoji currently exists in the requested server; it grants
    no actor permission. Unknown fields or a non-canonical ID make the reply invalid,
    which callers treat as provider unavailability rather than as a usable emoji.
    """

    model_config = ConfigDict(extra="forbid")
    allowed: Literal[True]
    emoji_id: UUID
    name: str = Field(strict=True, pattern=CUSTOM_EMOJI_NAME_PATTERN)

    _canonical_emoji_id = field_validator("emoji_id", mode="before")(_parse_canonical_uuid)


class ServerNavigationAccessDecision(BaseModel):
    """Accept compatible Servers admissions without changing navigation authority.

    Older Servers omits the independent settings revision. Its absence stays
    unavailable, while a present value must be lossless and bounded. Navigation
    still uses access_version; settings metadata never grants membership or
    advances the existing access fence. Other unexpected fields remain invalid.
    """

    model_config = ConfigDict(extra="forbid")
    allowed: Literal[True]
    server_id: UUID
    membership_id: UUID
    access_version: str = Field(pattern=r"^[1-9][0-9]{0,18}$")
    settings_version: str | None = Field(default=None, pattern=r"^[1-9][0-9]{0,18}$")
    _canonical_server_id = field_validator("server_id", mode="before")(_parse_canonical_uuid)
    _canonical_membership_id = field_validator("membership_id", mode="before")(
        _parse_canonical_uuid
    )

    @field_validator("access_version")
    @classmethod
    def _bounded_revision(cls, value: str) -> str:
        """Preserve exact revisions across Python and JavaScript receivers."""
        if int(value) > 9223372036854775807:
            raise ValueError("Invalid navigation revision")
        return value

    @field_validator("settings_version", mode="before")
    @classmethod
    def _bounded_settings_revision(cls, value: object) -> str:
        """Reject explicit null, coercion, noncanonical decimals and bigint overflow.

        Omission keeps the default None for old Servers. Present null is invalid,
        so a malformed upgraded response cannot masquerade as an old backend.
        """
        if not (
            isinstance(value, str)
            and value.isascii()
            and value.isdecimal()
            and not value.startswith("0")
            and len(value) <= 19
            and int(value) <= 9223372036854775807
        ):
            raise ValueError("Invalid settings revision")
        return value


class SettingsChangedPayload(BaseModel):
    """Carry metadata revision hints without content or authorization claims."""

    model_config = ConfigDict(extra="forbid")
    server_id: UUID
    settings_version: str
    _canonical_server_id = field_validator("server_id", mode="before")(_parse_canonical_uuid)

    @field_validator("settings_version", mode="before")
    @classmethod
    def _settings_revision(cls, value: object) -> str:
        """Apply exactly the same lossless revision rule as Servers admission."""
        return ServerNavigationAccessDecision._bounded_settings_revision(value)


class SettingsChangedEventEnvelope(BaseModel):
    """Validate the minimal committed settings event before local recipient selection."""

    model_config = ConfigDict(extra="forbid")
    id: UUID
    type: Literal["servers.settings_changed.v1"]
    occurred_at: AwareDatetime
    payload: SettingsChangedPayload
    _canonical_id = field_validator("id", mode="before")(_parse_canonical_uuid)


class ChannelAccessDecisionResponse(BaseModel):
    """Response payload returned by Servers channel access endpoint."""

    allowed: bool
    server_id: UUID | None = None
    membership_id: UUID | None = None
    access_version: int | None = None
    text_channel: bool = True


class ChannelVisibilityResponse(BaseModel):
    """Aggregate current visible text channels for one server membership."""

    server_id: UUID
    membership_id: UUID
    access_version: int
    text_channel_ids: list[UUID]
    next_cursor: str | None = None


class ServerAccessChangedPayload(BaseModel):
    """Describe the suspension state published by Servers for one community."""

    model_config = ConfigDict(frozen=True, extra="ignore")

    server_id: UUID
    access_version: int = Field(gt=0)
    suspended: bool
    actor_user_id: UUID
    acted_at: datetime

    @field_validator("acted_at")
    @classmethod
    def validate_acted_at(cls, value: datetime) -> datetime:
        """Reject naive timestamps from the shared event wire."""
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("acted_at must be timezone-aware")
        return value.astimezone(UTC)


class ServerAccessChangedEventEnvelope(BaseModel):
    """Validate the versioned suspension event produced by Servers."""

    model_config = ConfigDict(frozen=True, extra="ignore")

    id: UUID
    type: Literal["servers.access_changed.v1"] = "servers.access_changed.v1"
    occurred_at: datetime
    payload: ServerAccessChangedPayload

    @field_validator("occurred_at")
    @classmethod
    def validate_occurred_at(cls, value: datetime) -> datetime:
        """Reject naive envelope timestamps from the shared event wire."""
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("occurred_at must be timezone-aware")
        return value.astimezone(UTC)
