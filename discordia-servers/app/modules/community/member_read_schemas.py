"""Schemas and cursor codec for privileged community member reads."""

import base64
import binascii
import json
from dataclasses import dataclass
from typing import Annotated, Literal
from uuid import UUID

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictStr,
    field_validator,
)

RolePermissionName = Literal[
    "add_reactions",
    "administrator",
    "ban_members",
    "connect_voice",
    "create_invites",
    "manage_channels",
    "manage_emojis",
    "manage_messages",
    "manage_roles",
    "mention_everyone",
    "send_messages",
    "speak",
    "view_channels",
]

_MEMBER_READ_CURSOR_PREFIX = "v1."
_MAX_MEMBER_READ_CURSOR_LENGTH = 512
_MAX_ACCESS_VERSION = 2**63 - 1
_MEMBER_READ_CURSOR_FIELDS = frozenset(
    ("kind", "server_id", "actor_membership_id", "access_version", "anchor_id", "membership_id")
)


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
    value = f"{_MEMBER_READ_CURSOR_PREFIX}{token}"
    if len(value) > _MAX_MEMBER_READ_CURSOR_LENGTH:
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
    if not isinstance(value, str) or not 0 < len(value) <= _MAX_MEMBER_READ_CURSOR_LENGTH:
        raise ValueError("Invalid member read cursor")
    if not value.startswith(_MEMBER_READ_CURSOR_PREFIX):
        raise ValueError("Invalid member read cursor")
    encoded = value[len(_MEMBER_READ_CURSOR_PREFIX) :]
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
    add_reactions: StrictBool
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
        max_length=13, description="Complete sorted unique union from all explicit assignments"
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
