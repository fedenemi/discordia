"""Business logic for server creation and channel-access decisions."""

from datetime import UTC
from uuid import UUID

from fastapi import HTTPException, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.action_log import log_action
from app.db.transactions import read_only_repeatable_read
from app.integrations.object_storage.ports import (
    ServerIconStorage,
    ServerIconStorageError,
    ServerIconStorageUnavailableError,
    ValidatedServerIcon,
)
from app.modules.community import repository
from app.modules.community.access_repository import (
    NavigationSendAccess,
    find_channel_mention_author_access,
    find_everyone_mention_candidate_user_ids,
    find_mention_recipient_memberships,
    find_navigation_send_access,
    find_role_mention_candidate_user_ids,
    find_server_role_ids,
    find_visible_member_user_ids,
)
from app.modules.community.channel_mention_schemas import (
    ChannelMentionDecisionRequest,
    ChannelMentionDecisionResponse,
    ChannelMentionTarget,
    ChannelMentionTargetDecision,
    MentionDecision,
)
from app.modules.community.live_events import record_navigation_changed
from app.modules.community.models import Category, Channel, Server
from app.modules.community.ordering import require_channel_manager
from app.modules.community.schemas import (
    CategoryDetailResponse,
    ChannelAccessDecisionRequest,
    ChannelAccessDecisionResponse,
    ChannelDeletionResponse,
    ChannelDetailResponse,
    ChannelResponse,
    ChannelVisibilityResponse,
    CreateCategoryRequest,
    CreateChannelRequest,
    CreateServerRequest,
    CreateServerResponse,
    DeleteChannelRequest,
    NavigationCategoryResponse,
    NavigationChannelResponse,
    NavigationServerResponse,
    ServerListResponse,
    ServerNavigationAccessRequest,
    ServerNavigationAccessResponse,
    ServerNavigationResponse,
    ServerResponse,
    UpdateChannelRequest,
    decode_visibility_cursor,
    encode_visibility_cursor,
)


async def create_server(
    session: AsyncSession,
    user_id: UUID,
    request: CreateServerRequest,
) -> tuple[CreateServerResponse, bool]:
    """Create one complete community or replay a previously completed request.

    ``user_id`` plus the client ``request_id`` identifies a sequential retry. A found
    server returns its stored result; otherwise bootstrap and commit happen atomically.
    If a concurrent request wins the named owner/request uniqueness constraint, the
    loser reloads that committed result after rollback and returns the same response.

    The returned flag is true only for the transaction committed by this call. A new
    server stages the owner's membership event in the same transaction so Notifications
    can initialize unread state after the commit.
    """
    # Idempotency check: return existing server if request_id was already used.
    existing = await repository.find_server_by_creation_request(
        session, user_id, request.request_id
    )
    if existing is not None:
        _reject_deleted_creation_replay(existing)
        channels = await repository.find_channels_by_server(session, existing.id)
        return _build_response(existing, channels), False

    try:
        result = await repository.create_server_atomically(
            session,
            name=request.name,
            icon_url=request.icon_url,
            user_id=user_id,
            request_id=request.request_id,
        )
        await session.commit()
    except IntegrityError as error:
        await session.rollback()
        if not _is_creation_request_conflict(error):
            raise
        existing = await repository.find_server_by_creation_request(
            session, user_id, request.request_id
        )
        if existing is None:
            raise
        _reject_deleted_creation_replay(existing)
        channels = await repository.find_channels_by_server(session, existing.id)
        return _build_response(existing, channels), False

    log_action("Server created", server_id=result.server.id, actor_user_id=user_id)
    return _build_response(result.server, result.channels), True


async def create_server_with_icon(
    session: AsyncSession,
    user_id: UUID,
    request: CreateServerRequest,
    icon: ValidatedServerIcon | None,
    storage: ServerIconStorage | None,
) -> tuple[CreateServerResponse, bool]:
    """Coordinate icon storage with the existing atomic server bootstrap.

    The provider write is external to the database transaction. Resolve a completed
    owner/request replay first so sequential retries do not upload again; otherwise
    store the immutable validated bytes and pass only its public URL to
    ``create_server``, which atomically creates the server, membership, roles,
    channels, and outbox event. A concurrent winner can still make a second upload
    orphaned, and an uncertain provider response can do the same; unique object IDs
    make those objects non-overwriting. Provider failures are surfaced before any
    server transaction starts, while database rollback behavior stays in
    ``create_server``.
    """
    if icon is None:
        return await create_server(session, user_id, request)

    replay = await find_server_creation_replay(session, user_id, request.request_id)
    if replay is not None:
        return replay, False
    if storage is None:
        raise ServerIconStorageUnavailableError("No server icon provider is configured")

    try:
        icon_url = await storage.upload(icon)
    except (ServerIconStorageError, ServerIconStorageUnavailableError):
        raise
    except Exception as error:
        raise ServerIconStorageError("Server icon upload failed") from error

    return await create_server(
        session,
        user_id,
        request.model_copy(update={"icon_url": icon_url}),
    )


async def find_server_creation_replay(
    session: AsyncSession,
    user_id: UUID,
    request_id: UUID,
) -> CreateServerResponse | None:
    """Resolve an owner/request replay and end its read transaction before I/O.

    A replay returns the committed response and does not bind the new payload to the
    existing server. Rolling back the read transaction releases its connection
    before the caller performs a potentially slow provider request.
    """
    existing = await repository.find_server_by_creation_request(session, user_id, request_id)
    response = None
    if existing is not None:
        _reject_deleted_creation_replay(existing)
        channels = await repository.find_channels_by_server(session, existing.id)
        response = _build_response(existing, channels)
    await session.rollback()
    return response


def _reject_deleted_creation_replay(server: Server) -> None:
    """Keep an old creation identity from recreating or exposing a deleted server."""
    if server.deleted_at is not None:
        raise HTTPException(
            status_code=status.HTTP_410_GONE,
            detail="Server was permanently deleted",
            headers={"Cache-Control": "no-store"},
        )


def _is_creation_request_conflict(error: IntegrityError) -> bool:
    """Identify only the idempotency constraint among wrapped DB failures.

    Other integrity failures may indicate schema or data problems and must continue
    through the normal error path instead of being misreported as a successful
    replay. Driver exceptions may wrap the named constraint through cause/context
    chains, so inspect those links while avoiding cycles.
    """
    pending = [getattr(error, "orig", error)]
    seen: set[int] = set()
    while pending:
        candidate = pending.pop()
        if id(candidate) in seen:
            continue
        seen.add(id(candidate))
        if (
            getattr(candidate, "constraint_name", None)
            == "uq_servers_created_by_user_id_creation_request_id"
        ):
            return True
        for attribute in ("orig", "__cause__", "__context__"):
            nested = getattr(candidate, attribute, None)
            if nested is not None:
                pending.append(nested)
    return False


async def get_server_navigation_access_decision(
    session: AsyncSession, request: ServerNavigationAccessRequest
) -> ServerNavigationAccessResponse | None:
    """Allow a current member to watch for navigation restoration or withdrawal.

    Membership is sufficient even with zero roles. This capability carries no
    channel metadata and never replaces visibility checks in navigation or channel
    admission. Missing, suspended, and inaccessible servers remain indistinguishable.
    """
    facts = await repository.find_navigation_membership(session, request.user_id, request.server_id)
    if facts is None:
        return None
    server_id, membership_id, revision, settings_revision = facts
    return ServerNavigationAccessResponse(
        server_id=server_id,
        membership_id=membership_id,
        access_version=str(revision),
        settings_version=str(settings_revision),
    )


async def get_server_navigation(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
) -> ServerNavigationResponse:
    """Expose channel metadata only through the member's current visibility grants.

    Membership discovery survives loss of channel visibility: server identity and
    independent management hints remain. A channel-only allow may restore an entry
    even when server-wide view_channels is absent.
    Channel exceptions filter each entry, including channel-only view allows.
    Explicit grants are combined across current assignments; the selected default
    is never an implicit grant. Owners and administrators bypass visibility only,
    never membership or suspension. A read already in progress is not a lease.
    Hints remain presentation only; mutations and Communications admission recheck
    current authority. A missing server and one unavailable to the requester
    intentionally share one not-found response, while the ownership membership ID
    is presentation data for transfer-aware clients rather than authorization for
    a later mutation. Categories accompany visible channels for complete grouping;
    each channel's category ID lets clients regroup after a reload, and null still
    means synthetic General. Message and ban actions recheck their own current
    visibility, permission, membership, hierarchy, and target requirements.
    Each channel's send hint and the mute deadline come from the same predicate
    as the internal ``send_messages`` decision, read in one extra statement.
    """
    async with read_only_repeatable_read(session):
        server = await repository.find_server_for_member(session, user_id, server_id)
        if server is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Server not found",
            )

        is_owner, permissions = await repository.get_effective_permissions(
            session, server_id, user_id
        )
        can_view = is_owner or bool(permissions & {"administrator", "view_channels"})
        channels = await repository.find_visible_navigation_channels(session, user_id, server_id)
        categories = (
            await repository.find_categories_by_server(session, server_id)
            if can_view or channels
            else []
        )
        send_access = await find_navigation_send_access(session, user_id, server_id)
        return _build_navigation_response(
            server, categories, channels, is_owner, permissions, send_access
        )


def _navigation_channel_response(
    channel: Channel, send_access: NavigationSendAccess
) -> NavigationChannelResponse:
    """Map one visible channel with the member's current send decision for it.

    The flag is presentation only: it lets a client disable its composer before
    a send, while Communications still asks Servers on every message. It is false
    for voice channels, for a denied or missing ``send_messages`` grant, and for
    every channel while the member is muted.
    """
    return NavigationChannelResponse(
        id=channel.id,
        category_id=channel.category_id,
        name=channel.name,
        kind=channel.kind,
        topic=channel.topic,
        position=channel.position,
        version=channel.version,
        can_send_messages=channel.id in send_access.sendable_channel_ids,
    )


def _build_navigation_response(
    server: Server,
    categories: list[Category],
    channels: list[Channel],
    is_owner: bool,
    permissions: set[str],
    send_access: NavigationSendAccess,
) -> ServerNavigationResponse:
    """Map one consistent navigation snapshot, including persisted settings.

    Serialize the independent bigint revision without a floating-point conversion.
    Metadata remains visible to zero-role members even when the caller supplies
    empty channel/category collections; this response grants no mutation authority.
    The mute deadline explains why every send hint is false; a mute that ends
    naturally changes neither a revision nor this already-returned response.
    """
    mute_expires_at = send_access.mute_expires_at
    return ServerNavigationResponse(
        server=NavigationServerResponse(
            id=server.id,
            name=server.name,
            icon_url=server.icon_url,
            banner_url=server.banner_url,
            settings_version=str(server.settings_version),
            owner_membership_id=server.owner_membership_id,
        ),
        order_version=str(server.order_version),
        categories=[
            NavigationCategoryResponse(id=item.id, name=item.name, position=item.position)
            for item in categories
        ],
        channels=[_navigation_channel_response(item, send_access) for item in channels],
        can_delete_channels=is_owner or bool(permissions & _CHANNEL_MANAGEMENT_PERMISSIONS),
        can_manage_messages=is_owner
        or "administrator" in permissions
        or {"view_channels", "manage_messages"} <= permissions,
        mute_expires_at=mute_expires_at.astimezone(UTC) if mute_expires_at else None,
        can_manage_forbidden_words=is_owner
        or bool(permissions & {"administrator", "manage_messages"}),
        can_ban_members=is_owner or bool(permissions & {"administrator", "ban_members"}),
        can_view_metrics=is_owner or "administrator" in permissions,
        can_manage_server_settings=is_owner or "administrator" in permissions,
        can_manage_channel_permissions=is_owner
        or bool(permissions & {"administrator", "manage_roles"}),
    )


async def create_category(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    request: CreateCategoryRequest,
) -> CategoryDetailResponse:
    """Create one category after current membership and channel-management checks.

    Membership is evaluated before permissions or names so an outsider receives
    the same 404 as for a missing server. General remains a null channel
    placement, never a category row. The service gives known duplicate names a
    stable 409 and translates the database uniqueness race to the same response;
    rollback prevents a failed insertion from leaking partial transaction state.
    """
    server = await require_channel_manager(session, user_id, server_id)

    existing = await repository.find_category_by_name(session, server_id, request.name)
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Category name already exists in this server",
        )

    try:
        category = await repository.create_category(session, server_id=server_id, name=request.name)
        record_navigation_changed(session, server)
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Category name already exists in this server",
        ) from exc

    log_action(
        "Category created", server_id=server_id, category_id=category.id, actor_user_id=user_id
    )
    return CategoryDetailResponse(
        id=category.id,
        server_id=category.server_id,
        name=category.name,
        position=category.position,
        order_version=str(server.order_version),
        created_at=category.created_at,
    )


async def list_member_servers(
    session: AsyncSession,
    user_id: UUID,
    limit: int,
    cursor: UUID | None,
) -> ServerListResponse:
    """List only current memberships, one bounded page at a time.

    The cursor names a membership position, not authority. It must still belong
    to the authenticated user; a stale or foreign position is invalid rather than
    a way to discover another community. Each summary includes the current owner
    membership ID as presentation data. No application-side list is cached.
    Settings references and their lossless revision come from each stored server;
    they do not turn separate pages into one frozen settings snapshot.
    """
    position = None
    if cursor is not None:
        position = await repository.find_list_cursor(session, user_id, cursor)
        if position is None:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT)

    rows = await repository.list_servers_for_member(session, user_id, limit, position)
    page = rows[:limit]
    return ServerListResponse(
        servers=[
            NavigationServerResponse(
                id=server.id,
                name=server.name,
                icon_url=server.icon_url,
                banner_url=server.banner_url,
                settings_version=str(server.settings_version),
                owner_membership_id=server.owner_membership_id,
            )
            for server, _ in page
        ],
        next_cursor=page[-1][1].id if len(rows) > limit else None,
    )


async def create_channel(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    request: CreateChannelRequest,
) -> ChannelDetailResponse:
    """Create a channel only after checking current membership permissions.

    Membership is checked first so non-members keep the existing 404 response
    and cannot use the endpoint to discover a server. The owner is exempt;
    other members need ``manage_channels`` or ``administrator``. Check that
    grant before category or name lookups and before writing, so a denied
    member receives 403 without persisting a channel. Authorized requests keep
    the existing category 404 and duplicate-name 409 behavior.
    """
    server = await require_channel_manager(session, user_id, server_id)

    if request.category_id is not None:
        category = await repository.find_category_by_id(session, server_id, request.category_id)
        if category is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Category not found",
            )

    created = await _create_channel_with_unique_name(session, server, request)
    log_action("Channel created", server_id=server_id, channel_id=created.id, actor_user_id=user_id)
    return created


async def _create_channel_with_unique_name(
    session: AsyncSession,
    server: Server,
    request: CreateChannelRequest,
) -> ChannelDetailResponse:
    """Insert and commit a channel while preserving scoped name uniqueness.

    The lookup returns a stable 409 for an existing name, but concurrent
    requests can both pass it. The database uniqueness constraint closes that
    race; on conflict, roll back the operation before returning the same safe
    409 so no partial channel is committed. The successful ORM row is validated
    into the existing response schema through its attributes.
    """
    existing = await repository.find_channel_by_name(
        session, server.id, request.category_id, request.name
    )
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Channel name already exists in this scope",
        )

    try:
        channel = await repository.create_channel(
            session,
            server_id=server.id,
            category_id=request.category_id,
            name=request.name,
            kind=request.kind,
            topic=request.topic,
        )
        record_navigation_changed(session, server)
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Channel name already exists in this scope",
        ) from exc

    return _channel_detail_response(channel, server.order_version)


async def update_channel(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    channel_id: UUID,
    request: UpdateChannelRequest,
) -> ChannelDetailResponse:
    """Update channel metadata or placement under one authorization and version check.

    An explicit category UUID must belong to this server; an explicit null moves
    the channel to General, while omission preserves its current category. The
    final name and placement are checked together before the one versioned SQL
    update, then the database uniqueness constraint closes a concurrent race.
    """
    server = await require_channel_manager(session, user_id, server_id)

    channel = await repository.find_channel_by_id(session, server_id, channel_id)
    if channel is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Channel not found")

    category_was_provided = await _validate_channel_update(session, server_id, channel, request)
    # Recorded before the helper commits; its rollback paths discard this row too.
    record_navigation_changed(session, server)
    updated = await _commit_channel_update(
        session, server_id, channel_id, request, category_was_provided
    )
    log_action("Channel updated", server_id=server_id, channel_id=channel_id, actor_user_id=user_id)
    return _channel_detail_response(updated, server.order_version)


async def _validate_channel_update(
    session: AsyncSession,
    server_id: UUID,
    channel: Channel,
    request: UpdateChannelRequest,
) -> bool:
    """Validate the final category and scoped name while the server lock is held."""
    category_was_provided = "category_id" in request.model_fields_set
    final_category_id = request.category_id if category_was_provided else channel.category_id
    if category_was_provided and final_category_id is not None:
        category = await repository.find_category_by_id(session, server_id, final_category_id)
        if category is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Category not found")
    if request.name is not None or category_was_provided:
        duplicate = await repository.find_channel_by_name(
            session, server_id, final_category_id, request.name or channel.name
        )
        if duplicate is not None and duplicate.id != channel.id:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Channel name already exists in this scope",
            )
    return category_was_provided


async def _commit_channel_update(
    session: AsyncSession,
    server_id: UUID,
    channel_id: UUID,
    request: UpdateChannelRequest,
    category_was_provided: bool,
) -> Channel:
    """Commit one checked channel update and normalize expected write conflicts."""
    arguments = {
        "server_id": server_id,
        "channel_id": channel_id,
        "expected_version": request.version,
        "name": request.name,
        "topic": request.topic,
    }
    if category_was_provided:
        arguments["category_id"] = request.category_id
    try:
        updated = await repository.update_channel(session, **arguments)
        if updated is None:
            await session.rollback()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Channel version conflict",
            )
        await session.commit()
        return updated
    except IntegrityError as exc:
        await session.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Channel name already exists in this scope",
        ) from exc


def _channel_detail_response(channel: Channel, order_version: int) -> ChannelDetailResponse:
    """Expose one committed channel together with the current navigation revision."""
    return ChannelDetailResponse(
        id=channel.id,
        server_id=channel.server_id,
        category_id=channel.category_id,
        name=channel.name,
        kind=channel.kind,
        topic=channel.topic,
        position=channel.position,
        version=channel.version,
        order_version=str(order_version),
        created_at=channel.created_at,
    )


async def get_channel_access_decision(
    session: AsyncSession,
    request: ChannelAccessDecisionRequest,
) -> ChannelAccessDecisionResponse | None:
    """Return one current channel decision or no row for a safe denial.

    The repository performs membership, ownership, role, temporary mute, server,
    and channel checks in one statement. A current mute overrides even owner or
    administrator grants for ``send_messages`` and ``speak`` while leaving view
    and voice admission independent. Keeping denial as ``None`` lets transport
    use the same 404 body for missing and unauthorized resources.

    The returned access version describes that statement's snapshot, not a
    lasting admission token. This read-only decision cannot close a socket or
    reserve access against a later membership or role change.
    """

    if request.channel_id is None:
        raise ValueError("A single-channel request requires channel_id")

    result = await repository.find_internal_channel_access(
        session,
        user_id=request.user_id,
        server_id=request.server_id,
        channel_id=request.channel_id,
        permission=request.permission,
    )
    if result is None:
        return None

    return ChannelAccessDecisionResponse(
        server_id=result.server_id,
        membership_id=result.membership_id,
        access_version=result.access_version,
        text_channel=result.text_channel,
    )


async def get_channel_visibility(
    session: AsyncSession,
    request: ChannelAccessDecisionRequest,
) -> ChannelVisibilityResponse | None:
    """Return a current member's bounded, text-only visibility page.

    The cursor only resumes `(created_at, id)` ordering; the repository
    rechecks current authorization on every page. A membership deletion or
    role change therefore affects the next request immediately rather than
    being hidden by a cached page or a previously accepted cursor.
    """

    if request.limit is None:
        raise ValueError("A visibility request requires limit")

    cursor = decode_visibility_cursor(request.cursor) if request.cursor else None
    result = await repository.find_visible_text_channels(
        session,
        user_id=request.user_id,
        server_id=request.server_id,
        limit=request.limit,
        cursor_created_at=cursor.created_at if cursor else None,
        cursor_channel_id=cursor.channel_id if cursor else None,
    )
    if result is None:
        return None

    page = result.channels[: request.limit]
    has_more = len(result.channels) > request.limit
    next_cursor = encode_visibility_cursor(page[-1][1], page[-1][0]) if has_more else None
    return ChannelVisibilityResponse(
        server_id=result.server_id,
        membership_id=result.membership_id,
        access_version=result.access_version,
        text_channel_ids=[channel_id for channel_id, _ in page],
        next_cursor=next_cursor,
    )


def _build_response(server, channels) -> CreateServerResponse:
    """Acknowledge creation with current persisted metadata, including on replay.

    A request ID identifies the server rather than a frozen creation-time image
    or revision. Return stored settings without resetting them; these bootstrap
    channels remain distinct from a member's authorized navigation snapshot.
    """
    return CreateServerResponse(
        server=ServerResponse(
            id=server.id,
            name=server.name,
            icon_url=server.icon_url,
            banner_url=server.banner_url,
            settings_version=str(server.settings_version),
            owner_membership_id=server.owner_membership_id,
            default_role_id=server.default_role_id,
            order_version=str(server.order_version),
            created_at=server.created_at,
        ),
        channels=[
            ChannelResponse(
                id=ch.id,
                server_id=ch.server_id,
                name=ch.name,
                kind=ch.kind,
                position=ch.position,
                created_at=ch.created_at,
            )
            for ch in channels
        ],
    )


_CHANNEL_MANAGEMENT_PERMISSIONS = frozenset({"manage_channels", "administrator"})


async def delete_channel(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
    channel_id: UUID,
    request: DeleteChannelRequest,
) -> ChannelDeletionResponse:
    """Authorize, confirm, and fence one channel deletion transaction."""
    server = await require_channel_manager(session, user_id, server_id)

    channel = await repository.find_channel_by_id(session, server_id, channel_id)
    if channel is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Channel not found",
        )

    existing_tombstone = await repository.find_channel_deletion(session, channel_id)
    if existing_tombstone is not None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Channel not found",
        )

    if request.confirm_channel_name != channel.name:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Channel name confirmation does not match",
        )

    try:
        tombstone = await repository.delete_channel_with_tombstone(
            session, channel=channel, server=server, user_id=user_id
        )
        record_navigation_changed(session, server)
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="Channel is already being deleted"
        ) from exc

    log_action("Channel deleted", server_id=server_id, channel_id=channel_id, actor_user_id=user_id)
    return ChannelDeletionResponse(
        channel_id=tombstone.channel_id,
        server_id=tombstone.server_id,
        requested_at=tombstone.requested_at,
    )


async def _evaluate_user_mentions(
    session: AsyncSession,
    *,
    server_id: UUID,
    channel_id: UUID,
    user_targets: list[ChannelMentionTarget],
) -> tuple[dict[tuple[str, UUID | None], MentionDecision], set[UUID]]:
    """Resolve individual user mentions against current channel visibility in bulk.

    An individual mention requires that the target user is a current server member
    with effective visibility in the text channel. Visible members are added to the
    initial recipient set. Inaccessible or nonmember targets become plain_text.
    """
    target_user_ids = [t.target_id for t in user_targets if t.target_id is not None]
    visible_user_ids = await find_visible_member_user_ids(
        session, server_id=server_id, channel_id=channel_id, user_ids=target_user_ids
    )
    decisions: dict[tuple[str, UUID | None], MentionDecision] = {}
    recipients: set[UUID] = set()
    for target in user_targets:
        if target.target_id in visible_user_ids:
            decisions[(target.kind, target.target_id)] = "allowed"
            recipients.add(target.target_id)
        else:
            decisions[(target.kind, target.target_id)] = "plain_text"
    return decisions, recipients


async def _load_mass_mention_candidates(
    session: AsyncSession,
    *,
    server_id: UUID,
    channel_id: UUID,
    targets: list[ChannelMentionTarget],
) -> tuple[set[UUID], dict[UUID, list[UUID]], list[UUID]]:
    """Query audience candidates for valid role targets and everyone.

    Candidate selection is limited to 1,001 rows per mass target in PostgreSQL
    so that audience excess is detected without loading unbounded memberships.
    """
    role_ids = [t.target_id for t in targets if t.kind == "role" and t.target_id is not None]
    valid_role_ids = await find_server_role_ids(session, server_id=server_id, role_ids=role_ids)
    role_candidates = await find_role_mention_candidate_user_ids(
        session, server_id=server_id, channel_id=channel_id, role_ids=list(valid_role_ids)
    )
    everyone_candidates: list[UUID] = []
    if any(t.kind == "everyone" for t in targets):
        everyone_candidates = await find_everyone_mention_candidate_user_ids(
            session, server_id=server_id, channel_id=channel_id
        )
    return valid_role_ids, role_candidates, everyone_candidates


def _evaluate_mass_mentions(
    targets: list[ChannelMentionTarget],
    *,
    valid_role_ids: set[UUID],
    role_candidates: dict[UUID, list[UUID]],
    everyone_candidates: list[UUID],
    decisions: dict[tuple[str, UUID | None], MentionDecision],
    recipient_set: set[UUID],
) -> set[UUID]:
    """Evaluate role and everyone mentions in their order of appearance.

    If a mass target alone expanded to >= 1,001 candidates or would push the union
    of distinct recipients beyond the 1,000 user contract limit, it degrades to
    plain_text in its entirety, and evaluation continues with subsequent targets.
    """
    current_recipients = set(recipient_set)
    for target in targets:
        if target.kind == "user":
            continue
        if target.kind == "role":
            if target.target_id not in valid_role_ids:
                decisions[(target.kind, target.target_id)] = "plain_text"
                continue
            candidates = role_candidates.get(target.target_id, [])
        else:
            candidates = everyone_candidates

        if len(candidates) >= 1001 or len(current_recipients | set(candidates)) > 1000:
            decisions[(target.kind, target.target_id)] = "plain_text"
            continue

        decisions[(target.kind, target.target_id)] = "allowed"
        current_recipients.update(candidates)
    return current_recipients


async def _evaluate_channel_mentions(
    session: AsyncSession, request: ChannelMentionDecisionRequest, *, can_mass: bool
) -> tuple[dict[tuple[str, UUID | None], MentionDecision], set[UUID]]:
    """Apply individual-first audience policy before formatting the internal response.

    All queries remain inside the caller's read-only snapshot. The mass audience
    limit is applied to the union, while unauthorized mass targets remain plain text.
    """
    decisions, recipients = await _evaluate_user_mentions(
        session,
        server_id=request.server_id,
        channel_id=request.channel_id,
        user_targets=[t for t in request.targets if t.kind == "user"],
    )
    if not can_mass:
        decisions.update(
            {
                (t.kind, t.target_id): "plain_text"
                for t in request.targets
                if t.kind in ("role", "everyone")
            }
        )
        return decisions, recipients
    roles, candidates, everyone = await _load_mass_mention_candidates(
        session, server_id=request.server_id, channel_id=request.channel_id, targets=request.targets
    )
    return decisions, _evaluate_mass_mentions(
        request.targets,
        valid_role_ids=roles,
        role_candidates=candidates,
        everyone_candidates=everyone,
        decisions=decisions,
        recipient_set=recipients,
    )


async def get_channel_mention_decisions(
    session: AsyncSession,
    request: ChannelMentionDecisionRequest,
) -> ChannelMentionDecisionResponse | None:
    """Evaluate mention authorization and resolve visible recipients in one snapshot.

    An author who cannot send in this channel receives None, which translates
    to the standard 404 {"allowed": false} response. Individual mentions take
    priority against the 1,000 recipient limit, followed by mass mentions in
    order of appearance. Mass mentions require server-level mention_everyone
    authority (or owner/admin) and degrade to plain_text if they exceed limits.
    All evaluations run within a single read-only repeatable-read transaction.
    """
    async with read_only_repeatable_read(session):
        author = await find_channel_mention_author_access(
            session,
            user_id=request.user_id,
            server_id=request.server_id,
            channel_id=request.channel_id,
        )
        if author is None:
            return None

        decisions, recipients = await _evaluate_channel_mentions(
            session, request, can_mass=author.can_mention_everyone
        )

        target_decisions = [
            ChannelMentionTargetDecision(
                kind=t.kind,
                target_id=t.target_id,
                decision=decisions[(t.kind, t.target_id)],
            )
            for t in request.targets
        ]
        return ChannelMentionDecisionResponse(
            targets=target_decisions,
            recipients=await find_mention_recipient_memberships(
                session, server_id=request.server_id, user_ids=sorted(recipients)
            ),
        )
