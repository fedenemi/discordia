"""Assemble mention selector pages under the authoritative sending policy.

Each operation shares DIS-366's authorization and visibility predicates within
one read-only snapshot. This discovery endpoint is available to ordinary channel
writers without granting access to the administrative roster or role metadata.
Communications must still evaluate the final targets when a message is sent.
"""

import base64
import binascii
from uuid import UUID

from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.transactions import read_only_repeatable_read
from app.modules.community import access_repository
from app.modules.community.mention_options_schemas import (
    MentionOptionKind,
    MentionOptionsCursor,
    MentionOptionsPage,
    RoleMentionOption,
    UserMentionOption,
)


class MentionOptionsUnavailableError(Exception):
    """Hide missing resources and denied sending behind the same public error."""


class InvalidMentionOptionsCursorError(Exception):
    """Require restarting discovery with a valid cursor for the current scope."""


def _decode_cursor(
    value: str | None,
    *,
    kind: MentionOptionKind,
    server_id: UUID,
    channel_id: UUID,
    membership_id: UUID,
) -> MentionOptionsCursor | None:
    """Check position scope only after authorization; forged cursors grant nothing.

    Bounded, validated JSON avoids unsafe object deserialization. Kind-specific
    position fields prevent reinterpreting a user position as a role position.
    Membership binding also rejects continuations retained across leave/rejoin.
    """
    if value is None:
        return None
    try:
        if not 1 <= len(value) <= 1024:
            raise ValueError
        raw = base64.b64decode(value, altchars=b"-_", validate=True)
        cursor = MentionOptionsCursor.model_validate_json(raw)
        if (
            cursor.kind != kind
            or cursor.server_id != server_id
            or cursor.channel_id != channel_id
            or cursor.actor_membership_id != membership_id
            or (
                kind == "user"
                and (cursor.joined_at is None or cursor.hierarchy_position is not None)
            )
            or (
                kind == "role"
                and (cursor.hierarchy_position is None or cursor.joined_at is not None)
            )
            or (cursor.joined_at is not None and cursor.joined_at.utcoffset() is None)
        ):
            raise ValueError
    except (ValueError, binascii.Error, ValidationError):
        raise InvalidMentionOptionsCursorError from None
    return cursor


async def list_mention_options(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    channel_id: UUID,
    *,
    kind: MentionOptionKind,
    limit: int = 50,
    cursor: str | None = None,
) -> MentionOptionsPage:
    """Reauthorize every page and load at most one bounded page plus lookahead.

    Sending authority includes channel visibility, overrides and active mutes,
    even for owners/admins. Mass-mention authority gates role discovery and the
    everyone hint, but is never inferred from roster-management permission.
    Snapshot rollback releases the connection on success, failure or cancellation.
    """
    async with read_only_repeatable_read(session):
        author = await access_repository.find_channel_mention_author_access(
            session,
            user_id=user_id,
            server_id=server_id,
            channel_id=channel_id,
        )
        if author is None:
            raise MentionOptionsUnavailableError
        position = _decode_cursor(
            cursor,
            kind=kind,
            server_id=server_id,
            channel_id=channel_id,
            membership_id=author.membership_id,
        )
        if kind == "role" and not author.can_mention_everyone:
            return MentionOptionsPage(options=[], next_cursor=None, can_mention_everyone=False)
        return await _read_page(
            session,
            kind=kind,
            limit=limit,
            position=position,
            server_id=server_id,
            channel_id=channel_id,
            membership_id=author.membership_id,
            can_mass=author.can_mention_everyone,
        )


async def _read_page(
    session: AsyncSession,
    *,
    kind: MentionOptionKind,
    limit: int,
    position: MentionOptionsCursor | None,
    server_id: UUID,
    channel_id: UUID,
    membership_id: UUID,
    can_mass: bool,
) -> MentionOptionsPage:
    """Project minimal options and continue after the last returned position.

    Filtering happens before LIMIT; lookahead is never used as the next anchor.
    Role reorders may move positions between pages, so refresh starts a new scan.
    """
    if kind == "user":
        rows = await access_repository.find_visible_mention_option_users(
            session,
            server_id=server_id,
            channel_id=channel_id,
            limit=limit + 1,
            after=(position.joined_at, position.anchor_id) if position else None,
        )
        options = [UserMentionOption(target_id=row.user_id) for row in rows[:limit]]
    else:
        rows = await access_repository.find_mention_option_roles(
            session,
            server_id=server_id,
            limit=limit + 1,
            after=(position.hierarchy_position, position.anchor_id) if position else None,
        )
        options = [RoleMentionOption(target_id=row.id, name=row.name) for row in rows[:limit]]
    next_cursor = None
    if len(rows) > limit:
        row = rows[limit - 1]
        last = MentionOptionsCursor(
            kind=kind,
            server_id=server_id,
            channel_id=channel_id,
            actor_membership_id=membership_id,
            anchor_id=row.id,
            joined_at=row.joined_at if kind == "user" else None,
            hierarchy_position=row.hierarchy_position if kind == "role" else None,
        )
        next_cursor = base64.urlsafe_b64encode(last.model_dump_json().encode()).decode()
    return MentionOptionsPage(
        options=options, next_cursor=next_cursor, can_mention_everyone=can_mass
    )
