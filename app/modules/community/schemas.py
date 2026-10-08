"""Strict schemas for community creation, roles, moderation, and access decisions."""

import base64
import binascii
import json
from dataclasses import dataclass
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictInt,
    StrictStr,
    field_validator,
    model_validator,
)

AccessPermission = Literal[
    "view_channels", "send_messages", "connect_voice", "speak", "manage_messages"
]
RolePermissionName = Literal[
    "administrator",
    "ban_members",
    "connect_voice",
    "create_invites",
    "manage_channels",
    "manage_messages",
    "manage_roles",
    "send_messages",
    "speak",
    "view_channels",
]

_CURSOR_PREFIX = "v1."
_MAX_CURSOR_LENGTH = 512
_MAX_ACCESS_VERSION = 2**63 - 1
_MEMBER_READ_CURSOR_FIELDS = frozenset(
    ("kind", "server_id", "actor_membership_id", "access_version", "anchor_id", "membership_id")
)


@dataclass(frozen=True, slots=True)
class VisibilityCursor:
    """Decoded position for the text-channel visibility keyset."""

    created_at: datetime
    channel_id: UUID


def encode_visibility_cursor(created_at: datetime, channel_id: UUID) -> str:
    """Encode only the ordered page position into a URL-safe opaque value.

    The cursor is a position, not an authorization capability. Every request
    still rechecks the current membership, roles, server, and channel scope;
    therefore a caller who moves the position cannot bypass access control.
    """

    payload = json.dumps(
        {"created_at": created_at.isoformat(), "id": str(channel_id)},
        separators=(",", ":"),
        sort_keys=True,
    ).encode("utf-8")
    token = base64.urlsafe_b64encode(payload).decode("ascii").rstrip("=")
    return f"{_CURSOR_PREFIX}{token}"


def decode_visibility_cursor(value: str) -> VisibilityCursor:
    """Validate and decode an opaque text-channel visibility cursor."""

    if len(value) > _MAX_CURSOR_LENGTH or not value.startswith(_CURSOR_PREFIX):
        raise ValueError("Invalid visibility cursor")

    encoded = value[len(_CURSOR_PREFIX) :]
    allowed_characters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    if not encoded or any(character not in allowed_characters for character in encoded):
        raise ValueError("Invalid visibility cursor")

    try:
        padding = "=" * (-len(encoded) % 4)
        payload = base64.b64decode(
            encoded.encode("ascii") + padding.encode("ascii"),
            altchars=b"-_",
            validate=True,
        )
        decoded = json.loads(payload.decode("utf-8"))
        if not isinstance(decoded, dict) or set(decoded) != {"created_at", "id"}:
            raise ValueError
        created_at = datetime.fromisoformat(decoded["created_at"])
        if created_at.tzinfo is None or created_at.utcoffset() is None:
            raise ValueError
        channel_id = UUID(decoded["id"])
    except (binascii.Error, KeyError, TypeError, UnicodeDecodeError, ValueError):
        raise ValueError("Invalid visibility cursor") from None

    return VisibilityCursor(created_at=created_at, channel_id=channel_id)


@dataclass(frozen=True, slots=True)
class MemberReadCursor:
    """Bind an unsigned page position to its endpoint, scope, actor, and revision.

    Every continuation reauthorizes the actor and resolves the anchor inside
    scope; this value is a position, never an authorization credential.
    """

    kind: Literal["members", "member_roles"]
    server_id: UUID
    actor_membership_id: UUID
    access_version: str
    anchor_id: UUID
    membership_id: UUID | None


def _validate_member_read_version(value: object) -> str:
    """Keep signed-bigint revisions as strings so JSON numbers cannot round them."""
    if not (
        isinstance(value, str)
        and value.isascii()
        and value.isdecimal()
        and not value.startswith("0")
        and len(value) <= 19
        and int(value) <= _MAX_ACCESS_VERSION
    ):
        raise ValueError("Invalid member read version")
    return value


MemberReadVersion = Annotated[
    StrictStr,
    Field(
        min_length=1,
        max_length=19,
        pattern=r"^[1-9][0-9]{0,18}$",
        description="Canonical positive signed-64-bit decimal revision encoded as a string",
    ),
    AfterValidator(_validate_member_read_version),
]


def _canonical_member_read_uuid(value: object) -> UUID:
    """Reject alternate UUID spellings so cursor identity has one wire form."""
    if not isinstance(value, str):
        raise ValueError("Invalid member read cursor")
    try:
        result = UUID(value)
    except ValueError:
        raise ValueError("Invalid member read cursor") from None
    if str(result) != value:
        raise ValueError("Invalid member read cursor")
    return result


def _validate_member_read_cursor(cursor: MemberReadCursor) -> None:
    """Enforce codec shape; authority and current scope remain service checks."""
    if not isinstance(cursor, MemberReadCursor):
        raise ValueError("Invalid member read cursor")
    valid_kind = cursor.kind == "members" and cursor.membership_id is None
    valid_kind |= cursor.kind == "member_roles" and isinstance(cursor.membership_id, UUID)
    if not (
        valid_kind
        and isinstance(cursor.server_id, UUID)
        and isinstance(cursor.actor_membership_id, UUID)
        and isinstance(cursor.anchor_id, UUID)
    ):
        raise ValueError("Invalid member read cursor")
    _validate_member_read_version(cursor.access_version)


def encode_member_read_cursor(cursor: MemberReadCursor) -> str:
    """Encode a bounded position; each continuation still rechecks authority and scope."""
    _validate_member_read_cursor(cursor)
    payload = json.dumps(
        {
            "kind": cursor.kind,
            "server_id": str(cursor.server_id),
            "actor_membership_id": str(cursor.actor_membership_id),
            "access_version": cursor.access_version,
            "anchor_id": str(cursor.anchor_id),
            "membership_id": (
                str(cursor.membership_id) if cursor.membership_id is not None else None
            ),
        },
        separators=(",", ":"),
    ).encode("utf-8")
    token = base64.urlsafe_b64encode(payload).decode("ascii").rstrip("=")
    value = f"{_CURSOR_PREFIX}{token}"
    if len(value) > _MAX_CURSOR_LENGTH:
        raise ValueError("Invalid member read cursor")
    return value


def _member_cursor_json_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    """Reject duplicate keys rather than accepting the JSON parser's last value."""
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Invalid member read cursor")
    return result


def decode_member_read_cursor(value: str) -> MemberReadCursor:
    """Reject malformed or ambiguous wire values through one safe ``ValueError`` contract."""
    if not isinstance(value, str) or not 0 < len(value) <= _MAX_CURSOR_LENGTH:
        raise ValueError("Invalid member read cursor")
    if not value.startswith(_CURSOR_PREFIX):
        raise ValueError("Invalid member read cursor")
    encoded = value[len(_CURSOR_PREFIX) :]
    allowed = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    if not encoded or any(character not in allowed for character in encoded):
        raise ValueError("Invalid member read cursor")
    try:
        padding = "=" * (-len(encoded) % 4)
        payload = base64.b64decode(encoded + padding, altchars=b"-_", validate=True)
        if base64.urlsafe_b64encode(payload).decode("ascii").rstrip("=") != encoded:
            raise ValueError("Invalid member read cursor")
        data = json.loads(payload.decode("utf-8"), object_pairs_hook=_member_cursor_json_object)
        if not isinstance(data, dict) or set(data) != _MEMBER_READ_CURSOR_FIELDS:
            raise ValueError("Invalid member read cursor")
        membership = data["membership_id"]
        cursor = MemberReadCursor(
            kind=data["kind"],
            server_id=_canonical_member_read_uuid(data["server_id"]),
            actor_membership_id=_canonical_member_read_uuid(data["actor_membership_id"]),
            access_version=data["access_version"],
            anchor_id=_canonical_member_read_uuid(data["anchor_id"]),
            membership_id=None if membership is None else _canonical_member_read_uuid(membership),
        )
        _validate_member_read_cursor(cursor)
    except (binascii.Error, TypeError, UnicodeDecodeError, ValueError):
        raise ValueError("Invalid member read cursor") from None
    return cursor


class MemberReadQuery(BaseModel):
    limit: int = Field(default=50, ge=1, le=100, description="Page size from 1 through 100")
    cursor: StrictStr | None = Field(default=None, min_length=1, max_length=512)


class _MemberReadResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")


class RoleManagementMember(_MemberReadResponse):
    membership_id: UUID
    user_id: UUID


class RoleManagementMemberPage(_MemberReadResponse):
    server_id: UUID
    access_version: MemberReadVersion
    members: list[RoleManagementMember] = Field(
        max_length=100, description="Current members ordered by joined_at and membership UUID"
    )
    next_cursor: StrictStr | None = Field(max_length=512)


class MemberPermissionEligibility(_MemberReadResponse):
    ban_members: StrictBool
    connect_voice: StrictBool
    create_invites: StrictBool
    manage_channels: StrictBool
    manage_messages: StrictBool
    manage_roles: StrictBool
    send_messages: StrictBool
    speak: StrictBool
    view_channels: StrictBool


class MemberPermissionPresentation(_MemberReadResponse):
    """Describe server grant and current mute prerequisites, not channel authorization.

    Channel kind, resource scope, hierarchy, delegation, version, and operation
    guards still apply at execution. Natural mute expiry may change eligibility
    without changing the server access version.
    """

    scope: Literal["server"]
    explicit_grants: list[RolePermissionName] = Field(
        max_length=10, description="Complete sorted unique union from all explicit assignments"
    )
    is_owner: StrictBool
    is_administrator: StrictBool
    eligibility: MemberPermissionEligibility = Field(
        description="Server prerequisites only; channel and operation guards apply at execution"
    )
    restricted_permissions: list[Literal["send_messages", "speak"]] = Field(max_length=2)
    mute_expires_at: AwareDatetime | None = Field(
        description="UTC expiry, or null when no mute applies"
    )
    evaluated_at: AwareDatetime = Field(
        description="PostgreSQL instant used to evaluate mute expiry"
    )

    @field_validator("explicit_grants", "restricted_permissions")
    @classmethod
    def values_are_sorted_and_unique(cls, value: list[str]) -> list[str]:
        if value != sorted(set(value)):
            raise ValueError("Permission names must be sorted and unique")
        return value


class MemberRoleSnapshotPage(_MemberReadResponse):
    server_id: UUID
    membership_id: UUID
    user_id: UUID
    access_version: MemberReadVersion
    assigned_role_ids: list[UUID] = Field(
        max_length=100,
        description=(
            "Partial ascending UUID page; collect every compatible page through "
            "next_cursor null. Terminal page has its IDs, not earlier pages."
        ),
    )
    permission_presentation: MemberPermissionPresentation = Field(
        description=(
            "Complete presentation independent of the ID page. Use the latest successful value; "
            "mute expiry can change eligibility at an equal revision."
        )
    )
    next_cursor: StrictStr | None = Field(max_length=512)

    @field_validator("assigned_role_ids")
    @classmethod
    def role_ids_are_sorted_and_unique(cls, value: list[UUID]) -> list[UUID]:
        if value != sorted(set(value)):
            raise ValueError("Assigned role IDs must be sorted and unique")
        return value


class ChannelAccessDecisionRequest(BaseModel):
    """Strict single-channel or visibility-page request for internal callers.

    The endpoint deliberately uses one body type with an explicit shape check:
    a page cannot accidentally be interpreted as a channel decision, and extra
    fields cannot become an unreviewed future authorization input.
    """

    model_config = ConfigDict(extra="forbid")

    user_id: UUID
    server_id: UUID | None = None
    channel_id: UUID | None = None
    permission: AccessPermission = Field(
        default="view_channels",
        description=(
            "Single-channel decision: send_messages and manage_messages require a text channel; "
            "connect_voice and speak require a voice channel. Ordinary members need view_channels "
            "and the requested permission, possibly from different roles. Message moderation does "
            "not require send_messages. Owners and administrators bypass grants, never channel "
            "kind or current membership. A current temporary mute still denies send_messages and "
            "speak."
        ),
    )
    limit: StrictInt | None = Field(default=None, ge=1, le=100)
    cursor: str | None = None

    @model_validator(mode="before")
    @classmethod
    def require_one_request_shape(cls, value: object) -> object:
        if not isinstance(value, dict):
            return value

        keys = set(value)
        single_fields = {"user_id", "server_id", "channel_id", "permission"}
        page_fields = {"user_id", "server_id", "limit", "cursor"}
        if "channel_id" in keys:
            if not keys <= single_fields:
                raise ValueError("Single-channel and page fields cannot be mixed")
        elif "limit" in keys:
            if not keys <= page_fields:
                raise ValueError("Single-channel and page fields cannot be mixed")
        else:
            raise ValueError("Request must specify channel_id or limit")
        return value

    @field_validator("cursor")
    @classmethod
    def cursor_must_be_valid(cls, value: str | None) -> str | None:
        if value is not None:
            decode_visibility_cursor(value)
        return value

    @model_validator(mode="after")
    def require_non_null_shape_marker(self) -> "ChannelAccessDecisionRequest":
        if self.channel_id is None and self.limit is None:
            raise ValueError("Request must specify a non-null channel_id or limit")
        if self.limit is not None and self.server_id is None:
            raise ValueError("Visibility request requires server_id")
        return self


class ChannelAccessDecisionResponse(BaseModel):
    """Successful single-channel authorization decision."""

    model_config = ConfigDict(extra="forbid")

    allowed: Literal[True] = True
    server_id: UUID
    membership_id: UUID
    access_version: int = Field(gt=0)
    text_channel: bool


class ChannelVisibilityResponse(BaseModel):
    """Successful page of text channels visible to one current member."""

    model_config = ConfigDict(extra="forbid")

    allowed: Literal[True] = True
    server_id: UUID
    membership_id: UUID
    access_version: int = Field(gt=0)
    text_channel_ids: list[UUID]
    next_cursor: str | None


class CreateMemberMuteRequest(BaseModel):
    """Create one retry-safe temporary restriction from gateway-authenticated input."""

    model_config = ConfigDict(extra="forbid")

    request_id: UUID
    expires_at: AwareDatetime
    reason: str | None = Field(default=None, max_length=500)


class MemberMuteResponse(BaseModel):
    """Return retained mute state without exposing role grants as changed state."""

    model_config = ConfigDict(extra="forbid", from_attributes=True)

    id: UUID
    server_id: UUID
    membership_id: UUID
    created_by_user_id: UUID
    request_id: UUID
    reason: str | None
    created_at: datetime
    expires_at: datetime
    revoked_at: datetime | None
    revoked_by_user_id: UUID | None


class CreateServerRequest(BaseModel):
    """Client payload for creating a new community server.

    The ``request_id`` is a client-generated UUID used for retry idempotency. A later
    retry by the same user returns the previously created server, and database
    uniqueness prevents duplicate roots even when requests race.
    """

    name: str = Field(min_length=1, max_length=100)
    icon_url: str | None = Field(default=None, max_length=2048)
    request_id: UUID

    @field_validator("name")
    @classmethod
    def name_must_be_non_blank_after_strip(cls, value: str) -> str:
        """Store one printable trimmed name that also satisfies the database invariant."""
        if "\x00" in value:
            raise ValueError("Server name must not contain null bytes")
        stripped = value.strip()
        if not stripped:
            raise ValueError("Server name must not be blank")
        if not all(c.isprintable() for c in stripped) or any(c in "\r\n\t" for c in stripped):
            raise ValueError(
                "Server name must only contain printable characters and no line breaks"
            )
        return stripped

    @field_validator("icon_url")
    @classmethod
    def icon_url_must_look_like_a_url(cls, value: str | None) -> str | None:
        """Normalize absence and reject values outside the supported HTTP(S) shape."""
        if value is None:
            return None
        if "\x00" in value:
            raise ValueError("Icon URL must not contain null bytes")
        stripped = value.strip()
        if not stripped:
            return None
        if not stripped.startswith(("https://", "http://")):
            raise ValueError("Icon URL must start with https:// or http://")
        return stripped


class ChannelResponse(BaseModel):
    """Public representation of a channel created during server bootstrap."""

    id: UUID
    server_id: UUID
    name: str
    kind: str
    created_at: datetime


class ServerResponse(BaseModel):
    """Public representation of a newly created server."""

    id: UUID
    name: str
    icon_url: str | None
    owner_membership_id: UUID
    default_role_id: UUID
    created_at: datetime


class CreateServerResponse(BaseModel):
    """Combined response returned after successful server creation."""

    server: ServerResponse
    channels: list[ChannelResponse]


class NavigationServerResponse(BaseModel):
    """Server data required to identify an accessible navigation destination."""

    id: UUID
    name: str
    icon_url: str | None


class NavigationChannelResponse(BaseModel):
    """Channel data required to render a server navigation entry."""

    id: UUID
    category_id: UUID | None
    name: str
    kind: str
    topic: str
    version: int = Field(gt=0)


class NavigationCategoryResponse(BaseModel):
    """Category data required to regroup a server's navigation channels."""

    id: UUID
    name: str


class ServerNavigationResponse(BaseModel):
    """Member navigation and current UI hints, never mutation authorization."""

    server: NavigationServerResponse
    categories: list[NavigationCategoryResponse]
    channels: list[NavigationChannelResponse]
    can_delete_channels: bool
    can_manage_messages: bool


class AdminServerListQuery(BaseModel):
    """Bound administrative discovery and normalize its literal name prefix."""

    model_config = ConfigDict(extra="forbid")

    q: str = Field(default="", max_length=100, description="Case-insensitive name prefix.")
    limit: int = Field(default=50, ge=1, le=100)
    cursor: UUID | None = None

    @field_validator("q")
    @classmethod
    def normalize_prefix(cls, value: str) -> str:
        """An empty or whitespace-only prefix requests the complete bounded list."""
        return value.strip()


class AdminServerSummary(BaseModel):
    """Expose the minimum staff-facing state needed to identify a suspension."""

    id: UUID
    name: str
    member_count: int = Field(ge=0)
    created_at: AwareDatetime
    suspended_at: AwareDatetime | None


class AdminServerListResponse(BaseModel):
    servers: list[AdminServerSummary]
    next_cursor: UUID | None


class SuspendServerRequest(BaseModel):
    """Optional staff audit context retained with an active suspension only."""

    model_config = ConfigDict(extra="forbid")

    reason: str | None = Field(default=None, max_length=500)

    @field_validator("reason")
    @classmethod
    def normalize_reason(cls, value: str | None) -> str | None:
        """Avoid retaining whitespace-only audit data or unprintable control input."""
        if value is None:
            return None
        if "\x00" in value:
            raise ValueError("Suspension reason must not contain null bytes")
        stripped = value.strip()
        if not stripped:
            return None
        if not all(character.isprintable() for character in stripped) or any(
            character in "\r\n\t" for character in stripped
        ):
            raise ValueError("Suspension reason must contain printable single-line text")
        return stripped


class ServerSuspensionResponse(BaseModel):
    """Return the durable state and access fence after an idempotent staff command."""

    model_config = ConfigDict(extra="forbid")

    server_id: UUID
    suspended: bool
    access_version: int = Field(gt=0)
    acted_at: AwareDatetime


class ServerListQuery(BaseModel):
    """Bound each member's navigation list to one database-backed page."""

    model_config = ConfigDict(extra="forbid")

    limit: int = Field(default=50, ge=1, le=100)
    cursor: UUID | None = None


class ServerListResponse(BaseModel):
    """Return only member-visible server summaries and an optional next position."""

    servers: list[NavigationServerResponse]
    next_cursor: UUID | None


class CreateRoleRequest(BaseModel):
    """Accept only a printable role name, preserving its visible spelling.

    Validate the complete string before trimming so a control character at an
    edge cannot disappear and turn invalid input into a valid role name.
    """

    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=100)

    @field_validator("name", mode="before")
    @classmethod
    def name_must_be_printable(cls, value: object) -> object:
        """Reject controls on the original value before outer spaces are removed."""
        if not isinstance(value, str):
            raise ValueError("Role name must be a string")
        if not all(character.isprintable() for character in value):
            raise ValueError("Role name must only contain printable characters")
        return value.strip()


class ReplaceRolePermissionsRequest(BaseModel):
    """Describe a complete permission-set replacement with an exact role revision.

    An empty list removes every explicit grant. Permission names are a mathematical
    set, so this schema sorts and deduplicates them before the service compares or
    persists them. ``version`` is strict to prevent JSON coercion from bypassing the
    optimistic concurrency precondition used by the locked role mutation.
    """

    model_config = ConfigDict(extra="forbid")

    permissions: list[RolePermissionName] = Field(
        description="The complete explicit grant set; an empty list removes every grant"
    )
    version: StrictInt = Field(
        ge=1,
        le=2**63 - 1,
        json_schema_extra={"maximum": 2**63 - 1},
        description="The current positive signed-64-bit role version",
    )

    @field_validator("permissions")
    @classmethod
    def permissions_are_sorted_and_unique(cls, value: list[str]) -> list[str]:
        """Canonicalize grants so input order and duplicates never change meaning."""
        return sorted(set(value))


class RoleResponse(BaseModel):
    """Expose only the shared seven-field role object and explicit grants."""

    model_config = ConfigDict(extra="forbid")

    id: UUID
    server_id: UUID
    name: str
    permissions: list[RolePermissionName]
    hierarchy_position: StrictInt = Field(ge=0)
    version: StrictInt = Field(gt=0)
    is_default: StrictBool

    @field_validator("permissions")
    @classmethod
    def permissions_are_sorted_and_unique(cls, value: list[str]) -> list[str]:
        """Keep role objects stable even when callers pass unordered grant rows."""
        return sorted(set(value))


class SelectDefaultRoleRequest(BaseModel):
    """Accept one existing role UUID as the server's future-join default."""

    model_config = ConfigDict(extra="forbid")

    role_id: UUID


class DeleteRoleRequest(BaseModel):
    """Require only the caller's last observed role revision for deletion."""

    model_config = ConfigDict(extra="forbid")

    version: StrictInt = Field(
        gt=0,
        le=9223372036854775807,
        description="Positive signed 64-bit role revision returned by the role catalog",
        json_schema_extra={"maximum": 9223372036854775807},
    )


class RoleListQuery(BaseModel):
    """Bound a current role-catalog page and its UUID continuation position."""

    model_config = ConfigDict(extra="forbid")

    limit: int = Field(default=50, ge=1, le=100, description="Maximum number of roles to return")
    cursor: UUID | None = Field(
        default=None,
        description="UUID returned for the last role in the preceding page",
    )


class RoleListResponse(BaseModel):
    """Return one bounded role page and its optional next role UUID."""

    model_config = ConfigDict(extra="forbid")

    roles: list[RoleResponse]
    next_cursor: UUID | None


class RoleMemberResponse(BaseModel):
    """Expose only references to a currently assigned membership and its user."""

    model_config = ConfigDict(extra="forbid")

    membership_id: UUID
    user_id: UUID


class RoleMemberListQuery(BaseModel):
    """Bound one current assignment page with a membership UUID anchor."""

    model_config = ConfigDict(extra="forbid")

    limit: int = Field(default=50, ge=1, le=100, description="Maximum number of members to return")
    cursor: UUID | None = Field(
        default=None, description="Membership UUID returned as next_cursor by the preceding page"
    )


class RoleMemberListResponse(BaseModel):
    """Return a bounded page of explicit assignments without private user data."""

    model_config = ConfigDict(extra="forbid")

    members: list[RoleMemberResponse]
    next_cursor: UUID | None


class MemberRoleResponse(BaseModel):
    """Expose only the committed role-assignment outcome and access fence."""

    model_config = ConfigDict(extra="forbid")

    server_id: UUID
    membership_id: UUID = Field(
        description="The target's current membership incarnation in this server"
    )
    role_id: UUID
    assigned: StrictBool
    access_version: StrictInt = Field(
        ge=1,
        le=2**63 - 1,
        description="Committed server access version; preserve the full signed 64-bit value",
    )


class CreateChannelRequest(BaseModel):
    """Client payload for creating a text or voice channel in a server."""

    name: str = Field(min_length=1, max_length=100)
    kind: str = Field(pattern="^(text|voice)$")
    topic: str = Field(default="", max_length=1024)
    category_id: UUID | None = None

    @field_validator("name")
    @classmethod
    def name_must_be_normalized(cls, value: str) -> str:
        if "\x00" in value:
            raise ValueError("Channel name must not contain null bytes")
        stripped = value.strip().lower()
        if not stripped:
            raise ValueError("Channel name must not be blank")
        if not all(c.isprintable() for c in stripped) or any(c in "\r\n\t" for c in stripped):
            raise ValueError(
                "Channel name must only contain printable characters and no line breaks"
            )
        return stripped

    @field_validator("topic")
    @classmethod
    def topic_must_be_sanitized(cls, value: str) -> str:
        if "\x00" in value:
            raise ValueError("Channel topic must not contain null bytes")
        stripped = value.strip()
        if not all(c.isprintable() for c in stripped if c != "\n") or any(
            c in "\r\t" for c in stripped
        ):
            raise ValueError("Channel topic must only contain printable characters")
        return stripped


class CreateCategoryRequest(BaseModel):
    """Client payload for a category whose visible capitalization is retained."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=100)

    @field_validator("name", mode="before")
    @classmethod
    def name_must_be_normalized(cls, value: object) -> object:
        """Reject controls before trimming an otherwise printable display label.

        Ordinary outer spaces are presentation noise and may be removed. Control
        characters are invalid input even at the edges, so trimming must not erase
        them before validation and silently turn the request into a valid name.
        """
        if not isinstance(value, str):
            return value
        if "\x00" in value:
            raise ValueError("Category name must not contain null bytes")
        if not all(character.isprintable() for character in value):
            raise ValueError("Category name must only contain printable characters")
        stripped = value.strip()
        if not stripped:
            raise ValueError("Category name must not be blank")
        return stripped


class CategoryDetailResponse(BaseModel):
    """Detailed public representation of one server-owned category."""

    id: UUID
    server_id: UUID
    name: str
    created_at: datetime


class ChannelDetailResponse(BaseModel):
    """Detailed public representation of a community channel."""

    id: UUID
    server_id: UUID
    category_id: UUID | None
    name: str
    kind: str
    topic: str
    version: int
    created_at: datetime


class UpdateChannelRequest(BaseModel):
    """Partial channel metadata or placement update guarded by an optimistic version.

    An omitted category keeps the stored placement, while an explicit null moves
    the channel to the synthetic General grouping. That distinction is preserved
    through ``model_fields_set`` so a PATCH cannot accidentally detach a channel.
    """

    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=100)
    topic: str | None = Field(default=None, max_length=1024)
    category_id: UUID | None = None
    version: StrictInt = Field(gt=0)

    @field_validator("name")
    @classmethod
    def name_must_be_normalized(cls, value: str | None) -> str | None:
        if value is None:
            raise ValueError("Channel name must not be null")
        if "\x00" in value:
            raise ValueError("Channel name must not contain null bytes")
        stripped = value.strip().lower()
        if not stripped:
            raise ValueError("Channel name must not be blank")
        if not all(c.isprintable() for c in stripped) or any(c in "\r\n\t" for c in stripped):
            raise ValueError(
                "Channel name must only contain printable characters and no line breaks"
            )
        return stripped

    @field_validator("topic")
    @classmethod
    def topic_must_be_sanitized(cls, value: str | None) -> str | None:
        if value is None:
            raise ValueError("Channel topic must not be null")
        if "\x00" in value:
            raise ValueError("Channel topic must not contain null bytes")
        stripped = value.strip()
        if not all(c.isprintable() for c in stripped if c != "\n") or any(
            c in "\r\t" for c in stripped
        ):
            raise ValueError("Channel topic must only contain printable characters")
        return stripped

    @model_validator(mode="after")
    def require_at_least_one_change(self) -> "UpdateChannelRequest":
        if not self.model_fields_set & {"name", "topic", "category_id"}:
            raise ValueError("Request must include name, topic, or category_id")
        return self


class DeleteChannelRequest(BaseModel):
    """Explicit confirmation payload for channel deletion.

    The client must send the channel's current name to prevent accidental
    deletions.  The comparison is case-sensitive against the stored
    (already-lowered) name.
    """

    confirm_channel_name: str = Field(min_length=1, max_length=100)

    @field_validator("confirm_channel_name")
    @classmethod
    def confirmation_must_be_non_blank(cls, value: str) -> str:
        stripped = value.strip().lower()
        if not stripped:
            raise ValueError("Confirmation channel name must not be blank")
        return stripped


class ChannelDeletionResponse(BaseModel):
    """Acknowledgement that a channel has been fenced and cleanup enqueued."""

    channel_id: UUID
    server_id: UUID
    requested_at: datetime


class CreateInvitationRequest(BaseModel):
    """Bound use counts to PostgreSQL integers and require an explicit timezone.

    Null/omitted options mean unlimited; zero never stands for unlimited. The
    service checks expiry against its clock after obtaining the mutation lock,
    since validation before a lock wait could accept an already-expired link.
    """

    model_config = ConfigDict(extra="forbid")

    expires_at: AwareDatetime | None = None
    max_uses: StrictInt | None = Field(default=None, ge=1, le=2_147_483_647)


class InvitationResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    server_id: UUID
    created_by_user_id: UUID
    created_at: datetime
    expires_at: datetime | None
    max_uses: int | None
    use_count: int
    revoked_at: datetime | None


class CreatedInvitationResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    invitation: InvitationResponse
    invite_url: str = Field(repr=False)


class InvitationPageRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    limit: int = Field(default=50, ge=1, le=100)
    cursor: UUID | None = None


class InvitationPageResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    invitations: list[InvitationResponse]
    next_cursor: UUID | None


class RedeemInvitationRequest(BaseModel):
    """Accept the fragment bearer only in a protected request body."""

    model_config = ConfigDict(extra="forbid")

    token: str


class InvitationJoinResponse(BaseModel):
    """Give clients enough identity to navigate without exposing invitation state."""

    model_config = ConfigDict(from_attributes=True)

    server_id: UUID
    membership_id: UUID
    joined: bool
