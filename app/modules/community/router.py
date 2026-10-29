"""Public HTTP transport for community, role, invitation, and moderation operations."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import JSONResponse
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.datastructures import FormData, UploadFile

from app.db.session import get_session
from app.integrations.object_storage.ports import (
    ServerIconStorage,
    ServerIconStorageError,
    ServerIconStorageUnavailableError,
    ValidatedServerIcon,
)
from app.modules.community.administration import AdministrativeActor, list_administrative_servers
from app.modules.community.administration_repository import SqlAlchemyAdministrativeServerRepository
from app.modules.community.deps import (
    get_administrative_actor,
    get_current_user_id,
    get_invitation_service,
    get_moderation_service,
)
from app.modules.community.invitations import InvitationService, InvitationUnavailableError
from app.modules.community.moderation import ModerationService
from app.modules.community.roles import (
    assign_role,
    create_role,
    delete_role,
    list_role_members,
    list_roles,
    remove_role,
    reorder_role,
    replace_role_permissions,
    select_default_role,
)
from app.modules.community.schemas import (
    AdminServerListQuery,
    AdminServerListResponse,
    CategoryDetailResponse,
    ChannelDeletionResponse,
    ChannelDetailResponse,
    CreateCategoryRequest,
    CreateChannelRequest,
    CreatedInvitationResponse,
    CreateInvitationRequest,
    CreateMemberMuteRequest,
    CreateRoleRequest,
    CreateServerRequest,
    CreateServerResponse,
    DeleteChannelRequest,
    DeleteRoleRequest,
    InvitationJoinResponse,
    InvitationPageRequest,
    InvitationPageResponse,
    MemberMuteResponse,
    MemberRoleResponse,
    ModeratableMemberPageQuery,
    ModeratableMemberPageResponse,
    RedeemInvitationRequest,
    ReorderRoleRequest,
    ReorderRoleResponse,
    ReplaceRolePermissionsRequest,
    RoleListQuery,
    RoleListResponse,
    RoleMemberListQuery,
    RoleMemberListResponse,
    RoleResponse,
    SelectDefaultRoleRequest,
    ServerListQuery,
    ServerListResponse,
    ServerNavigationResponse,
    ServerSuspensionResponse,
    SuspendServerRequest,
    UpdateChannelRequest,
)
from app.modules.community.server_icons import (
    MAX_SERVER_ICON_BYTES,
    InvalidServerIconError,
    validate_server_icon,
)
from app.modules.community.service import (
    create_category,
    create_channel,
    create_server_with_icon,
    delete_channel,
    get_server_navigation,
    list_member_servers,
    update_channel,
)
from app.modules.community.suspension import reactivate_server, suspend_server
from app.modules.community.suspension_repository import SqlAlchemyServerSuspensionRepository

router = APIRouter()

CurrentUserId = Annotated[UUID, Depends(get_current_user_id)]
DbSession = Annotated[AsyncSession, Depends(get_session)]


@router.post(
    "",
    response_model=CreateServerResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create a new server",
    description=(
        "Atomically create a server with owner membership, default role "
        "with baseline permissions, and default text/voice channels. "
        "Idempotent via the client-supplied request_id."
    ),
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "application/json": {"schema": CreateServerRequest.model_json_schema()},
                "multipart/form-data": {
                    "schema": {
                        "type": "object",
                        "required": ["name", "request_id"],
                        "properties": {
                            "name": {"type": "string", "maxLength": 100},
                            "request_id": {"type": "string", "format": "uuid"},
                            "icon": {"type": "string", "format": "binary"},
                        },
                    }
                },
            },
        }
    },
)
async def create_server_endpoint(
    request: Request,
    user_id: CurrentUserId,
    session: DbSession,
) -> JSONResponse | CreateServerResponse:
    """Create through the JSON or multipart HTTP transport contract."""
    return await _handle_server_creation(request, user_id, session)


async def _handle_server_creation(
    request: Request,
    user_id: UUID,
    session: AsyncSession,
) -> JSONResponse | CreateServerResponse:
    """Parse one transport representation and delegate creation coordination."""
    media_type = request.headers.get("content-type", "").partition(";")[0].strip().lower()
    if media_type == "application/json" or media_type.endswith("+json"):
        parsed = await _parse_json_server_request(request)
        if isinstance(parsed, JSONResponse):
            return parsed
        body, icon = parsed, None
    elif media_type == "multipart/form-data":
        parsed = await _parse_multipart_server_request(request)
        if isinstance(parsed, JSONResponse):
            return parsed
        body, icon = parsed
    else:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="Expected a JSON or multipart server creation request",
        )

    try:
        storage: ServerIconStorage | None = getattr(request.app.state, "server_icon_storage", None)
        response, created = await create_server_with_icon(
            session,
            user_id,
            body,
            icon,
            storage,
        )
    except ServerIconStorageUnavailableError as error:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Server icon uploads are unavailable",
        ) from error
    except ServerIconStorageError as error:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Server icon upload failed",
        ) from error
    return _creation_response(response, created)


async def _parse_json_server_request(
    request: Request,
) -> CreateServerRequest | JSONResponse:
    """Validate JSON input while returning only safe body-level error details."""
    try:
        return CreateServerRequest.model_validate(await request.json())
    except (ValueError, UnicodeDecodeError, ValidationError) as error:
        return _invalid_create_request(error)


def _parse_multipart_fields(
    form: FormData,
) -> tuple[CreateServerRequest, UploadFile | None]:
    """Enforce the single-value multipart schema before reading image bytes."""
    values: dict[str, list[object]] = {}
    for key, value in form.multi_items():
        if key not in {"name", "request_id", "icon"}:
            raise HTTPException(status_code=422, detail="Invalid multipart server fields")
        values.setdefault(key, []).append(value)
    if (
        len(values.get("name", [])) != 1
        or len(values.get("request_id", [])) != 1
        or len(values.get("icon", [])) > 1
        or not isinstance(values["name"][0], str)
        or not isinstance(values["request_id"][0], str)
    ):
        raise HTTPException(status_code=422, detail="Invalid multipart server fields")
    body = CreateServerRequest.model_validate(
        {"name": values["name"][0], "request_id": values["request_id"][0]}
    )
    upload = values.get("icon", [None])[0]
    if upload is not None and not isinstance(upload, UploadFile):
        raise HTTPException(status_code=422, detail="Invalid server icon upload")
    return body, upload


async def _read_server_icon(
    upload: UploadFile | None,
) -> ValidatedServerIcon | None:
    """Bound multipart reads and validate bytes before service or provider access."""
    if upload is None:
        return None
    try:
        if upload.size is not None and upload.size > MAX_SERVER_ICON_BYTES:
            raise InvalidServerIconError("Server icons must be no larger than 5 MiB")
        content = await upload.read(MAX_SERVER_ICON_BYTES + 1)
        return validate_server_icon(content, upload.content_type)
    except InvalidServerIconError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except Exception as error:
        raise HTTPException(status_code=422, detail="The uploaded image is invalid") from error


async def _parse_multipart_server_request(
    request: Request,
) -> tuple[CreateServerRequest, ValidatedServerIcon | None] | JSONResponse:
    """Parse multipart fields and close temporary uploads after bounded reading.

    Field names, multiplicity, and model validation are checked before bytes are
    offered to storage. Temporary spooled files are closed on success and every
    parse, validation, or upload error path.
    """
    form = await request.form(
        max_files=1,
        max_fields=3,
        max_part_size=MAX_SERVER_ICON_BYTES + 1,
    )
    received_uploads = [value for _, value in form.multi_items() if isinstance(value, UploadFile)]
    try:
        try:
            body, upload = _parse_multipart_fields(form)
        except ValidationError as error:
            return _invalid_create_request(error)
        return body, await _read_server_icon(upload)
    finally:
        for upload in received_uploads:
            await upload.close()


def _creation_response(
    response: CreateServerResponse,
    created: bool,
) -> JSONResponse | CreateServerResponse:
    """Use HTTP 200 for either sequential or concurrent idempotent replay."""
    if not created:
        return JSONResponse(
            status_code=status.HTTP_200_OK,
            content=response.model_dump(mode="json"),
        )
    return response


def _invalid_create_request(error: Exception) -> JSONResponse:
    """Return safe validation details without echoing multipart or secret input."""
    if isinstance(error, ValidationError):
        details = [
            {key: value for key, value in item.items() if key in {"loc", "msg", "type"}}
            for item in error.errors(include_input=False, include_context=False)
        ]
    else:
        details = [
            {
                "loc": ["body"],
                "msg": "Invalid JSON body",
                "type": "value_error",
            }
        ]
    return JSONResponse(status_code=422, content={"detail": details})


@router.get(
    "",
    response_model=ServerListResponse,
    summary="List the authenticated user's servers",
    description="Return one bounded page of servers with current membership.",
)
async def list_servers_endpoint(
    query: Annotated[ServerListQuery, Query()],
    user_id: CurrentUserId,
    session: DbSession,
    response: Response,
) -> ServerListResponse:
    """Keep private navigation data out of shared HTTP caches."""
    result = await list_member_servers(session, user_id, query.limit, query.cursor)
    response.headers["Cache-Control"] = "no-store"
    return result


@router.get(
    "/admin",
    response_model=AdminServerListResponse,
    summary="List all platform servers for staff",
    description=(
        "List servers by descending creation time and UUID, with current member counts. "
        "Search by literal case-insensitive name prefix. Restart pagination after changing "
        "the search or when the cursor's server no longer exists or matches."
    ),
    responses={401: {"description": "Invalid identity"}, 403: {"description": "Staff required"}},
)
async def list_administrative_servers_endpoint(
    query: Annotated[AdminServerListQuery, Query()],
    actor: Annotated[AdministrativeActor, Depends(get_administrative_actor)],
    session: DbSession,
    response: Response,
) -> AdminServerListResponse:
    """Delegate global staff authorization and keep the resulting page out of caches."""
    result = await list_administrative_servers(
        SqlAlchemyAdministrativeServerRepository(session),
        actor,
        limit=query.limit,
        q=query.q,
        cursor=query.cursor,
    )
    response.headers["Cache-Control"] = "no-store"
    return result


@router.post(
    "/{server_id}/suspension",
    response_model=ServerSuspensionResponse,
    summary="Suspend a server without deleting its content",
    description=(
        "Require the shared platform staff identity, deny member access, and publish an "
        "access-version change for active downstream sessions. Repeating a suspension is "
        "idempotent and does not create another event."
    ),
    responses={
        401: {"description": "Invalid identity"},
        403: {"description": "Staff required"},
        404: {"description": "Server not found"},
    },
)
async def suspend_server_endpoint(
    server_id: UUID,
    body: SuspendServerRequest,
    actor: Annotated[AdministrativeActor, Depends(get_administrative_actor)],
    session: DbSession,
    response: Response,
) -> ServerSuspensionResponse:
    """Run a staff suspension through the common actor contract from DIS-241."""
    result = await suspend_server(
        SqlAlchemyServerSuspensionRepository(session), actor, server_id, body.reason
    )
    response.headers["Cache-Control"] = "no-store"
    return result


@router.delete(
    "/{server_id}/suspension",
    response_model=ServerSuspensionResponse,
    summary="Reactivate a suspended server",
    description=(
        "Restore member access without recreating or modifying channels, roles, or "
        "memberships. Repeating a reactivation is idempotent."
    ),
    responses={
        401: {"description": "Invalid identity"},
        403: {"description": "Staff required"},
        404: {"description": "Server not found"},
    },
)
async def reactivate_server_endpoint(
    server_id: UUID,
    actor: Annotated[AdministrativeActor, Depends(get_administrative_actor)],
    session: DbSession,
    response: Response,
) -> ServerSuspensionResponse:
    """Run reactivation with the same staff identity and access-event contract."""
    result = await reactivate_server(
        SqlAlchemyServerSuspensionRepository(session), actor, server_id
    )
    response.headers["Cache-Control"] = "no-store"
    return result


@router.get(
    "/{server_id}/roles",
    response_model=RoleListResponse,
    summary="List the current server role catalog",
    description=(
        "Return bounded role metadata to any current member of an active server. "
        "Pages use ascending hierarchy_position and role UUID; the cursor is the "
        "last role UUID from the preceding page and is not an authorization token. "
        "Every page includes the current decimal-string access_version. Restart "
        "when it differs across accumulated pages, or when a removed or invalid "
        "cursor is rejected."
    ),
    responses={
        403: {"description": "Missing required permission"},
        404: {"description": "Server not found"},
        422: {"description": "Invalid query or role list cursor"},
    },
)
async def list_roles_endpoint(
    server_id: UUID,
    query: Annotated[RoleListQuery, Query()],
    user_id: CurrentUserId,
    session: DbSession,
    response: Response,
) -> RoleListResponse:
    """Keep current membership-dependent catalog pages out of shared caches."""
    result = await list_roles(session, user_id, server_id, query.limit, query.cursor)
    response.headers["Cache-Control"] = "no-store"
    return result


@router.put(
    "/{server_id}/roles/order",
    response_model=ReorderRoleResponse,
    summary="Reorder one role in the server hierarchy",
    description=(
        "Move one positive role immediately before another positive role, or send "
        "it to the weakest slot when before_role_id is null. Position zero is the "
        "immutable base role. Supply the role catalog's access_version as an "
        "optimistic precondition. Owners may move any positive role; other current "
        "administrators and role managers may affect only roles strictly below "
        "their strongest assigned role. A real move updates affected role revisions, "
        "advances access_version once, and stages one permissions invalidation."
    ),
    responses={
        401: {"description": "Invalid trusted user identity"},
        403: {"description": "Missing permission or hierarchy authority"},
        404: {"description": "Server or role not found"},
        409: {
            "description": ("Stale access version, immutable base role, or exhausted role revision")
        },
        422: {"description": "Invalid body or server UUID"},
    },
)
async def reorder_role_endpoint(
    server_id: UUID,
    body: ReorderRoleRequest,
    user_id: CurrentUserId,
    session: DbSession,
    response: Response,
) -> ReorderRoleResponse:
    """Delegate the locked hierarchy mutation and keep its result private."""
    result = await reorder_role(session, user_id, server_id, body)
    response.headers["Cache-Control"] = "no-store"
    return result


@router.get(
    "/{server_id}/roles/{role_id}/members",
    response_model=RoleMemberListResponse,
    summary="List members assigned to a server role",
    description=(
        "Return bounded, explicitly assigned current membership and user references. "
        "The actor must be a current member with owner, administrator, or manage_roles "
        "authority; role grants do not impose the mutation delegation ceiling. Pages "
        "are ordered by membership UUID and reflect current state independently. A "
        "missing or no-longer-assigned cursor returns 422; restart from the first page. "
        "Default selection alone is not an assignment. Results omit profiles and audit data."
    ),
    responses={
        401: {"description": "Invalid trusted user identity"},
        403: {"description": "Missing required permission"},
        404: {"description": "Server not found or role not found"},
        422: {"description": "Invalid query, UUID, or role member list cursor"},
    },
)
async def list_role_members_endpoint(
    server_id: UUID,
    role_id: UUID,
    query: Annotated[RoleMemberListQuery, Query()],
    user_id: CurrentUserId,
    session: DbSession,
    response: Response,
) -> RoleMemberListResponse:
    """Delegate role-member policy and keep its references out of shared caches."""
    result = await list_role_members(
        session, user_id, server_id, role_id, query.limit, query.cursor
    )
    response.headers["Cache-Control"] = "no-store"
    return result


@router.post(
    "/{server_id}/roles",
    response_model=RoleResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create a server role",
    description=(
        "Create an unassigned, non-default role with the five bootstrap member "
        "grants. Current owners and administrators may create it; a manage_roles "
        "member must already hold every initial grant. The unwrapped response uses "
        "the common seven-field role object."
    ),
    responses={
        403: {"description": "Missing required permission"},
        404: {"description": "Server not found"},
        422: {"description": "Invalid role name or request fields"},
    },
)
async def create_role_endpoint(
    server_id: UUID,
    body: CreateRoleRequest,
    user_id: CurrentUserId,
    session: DbSession,
    response: Response,
) -> RoleResponse:
    """Delegate role policy and return only after its transaction commits."""
    result = await create_role(session, user_id, server_id, body)
    response.headers["Cache-Control"] = "no-store"
    return result


@router.put(
    "/{server_id}/default-role",
    response_model=RoleResponse,
    summary="Select the default role for future members",
    description=(
        "Select an existing role in this server for subsequently joined members. "
        "Current owners and administrators may select any role; a manage_roles "
        "member must already hold every explicit grant on the selected role. "
        "Existing assignments and role/access versions are unchanged."
    ),
    responses={
        403: {"description": "Missing required permission"},
        404: {"description": "Server or role not found"},
        422: {"description": "Invalid role ID or request fields"},
    },
)
async def select_default_role_endpoint(
    server_id: UUID,
    body: SelectDefaultRoleRequest,
    user_id: CurrentUserId,
    session: DbSession,
    response: Response,
) -> RoleResponse:
    """Delegate the locked selection and return only after its commit succeeds."""
    result = await select_default_role(session, user_id, server_id, body)
    response.headers["Cache-Control"] = "no-store"
    return result


@router.delete(
    "/{server_id}/roles/{role_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    summary="Delete a server role",
    response_description=("Role, assignments, and grants deleted; the response body is empty."),
    description=(
        "Delete a non-default role using the required JSON body containing its last "
        "observed positive signed 64-bit version. Assignments and explicit grants "
        "are removed atomically. Owners and administrators bypass the limited "
        "manager grant ceiling; managers must already hold every target grant. "
        "Select a replacement before deleting the current default."
    ),
    responses={
        403: {"description": "Missing required permission"},
        404: {
            "description": (
                "Server not found (inaccessible, suspended, or non-member) or "
                "Role not found (absent or cross-server)"
            )
        },
        409: {
            "description": (
                "Default role cannot be deleted or Role version conflict; selected "
                "default rejection takes precedence when both apply"
            )
        },
        422: {"description": "Invalid server/role UUID or version body"},
    },
)
async def delete_role_endpoint(
    server_id: UUID,
    role_id: UUID,
    body: DeleteRoleRequest,
    user_id: CurrentUserId,
    session: DbSession,
) -> Response:
    """Keep Gateway identity and validated command data separate from policy.

    The Gateway ingress supplies the trusted identity consumed by
    ``CurrentUserId``; typed UUID path fields and ``DeleteRoleRequest`` carry
    only the target and revision, never the actor. The service rechecks current
    membership, authority, and role scope, then commits its transaction.
    Awaiting it means this handler sends 204 only after assignment/grant cleanup,
    the access-version increment, and the outbox intent commit together.

    This mutation depends on current membership and permissions, so success uses
    ``no-store``. The shared error handler applies the same rule to expected
    identity, validation, and domain failures on this role-resource path.
    ``DbSession`` is request-scoped and does not commit automatically; if flush
    or commit fails, dependency teardown rolls back unfinished work and this
    handler returns no success response.
    """
    await delete_role(session, user_id, server_id, role_id, body)
    return Response(
        status_code=status.HTTP_204_NO_CONTENT,
        headers={"Cache-Control": "no-store"},
    )


@router.put(
    "/{server_id}/members/{membership_id}/roles/{role_id}",
    response_model=MemberRoleResponse,
    summary="Assign a role to a current membership incarnation",
    description=(
        "Assign one server-scoped role to the target's current membership incarnation. "
        "An existing assignment returns the same 200 response after current checks. "
        "The actor comes from Gateway identity; Servers rechecks role-management authority "
        "and target scope before committing a real change."
    ),
    responses={
        401: {"description": "Invalid trusted Gateway identity"},
        403: {"description": "Missing required permission"},
        404: {"description": "Server, member, or role not found"},
        422: {"description": "Invalid UUID path parameter or trusted identity"},
    },
)
async def assign_role_endpoint(
    server_id: UUID,
    membership_id: UUID,
    role_id: UUID,
    user_id: CurrentUserId,
    session: DbSession,
    response: Response,
) -> MemberRoleResponse:
    """Delegate the bodyless grant and return only after its transaction commits."""
    result = await assign_role(session, user_id, server_id, membership_id, role_id)
    response.headers["Cache-Control"] = "no-store"
    return result


@router.delete(
    "/{server_id}/members/{membership_id}/roles/{role_id}",
    response_model=MemberRoleResponse,
    summary="Remove a role from a current membership incarnation",
    description=(
        "Remove one server-scoped role from the target's current membership incarnation. "
        "An absent assignment returns the same 200 response after current checks. Other "
        "assigned roles retain their grants; the selected default is not implicit. The "
        "actor comes from Gateway identity and Servers rechecks current authority."
    ),
    responses={
        401: {"description": "Invalid trusted Gateway identity"},
        403: {"description": "Missing required permission"},
        404: {"description": "Server, member, or role not found"},
        422: {"description": "Invalid UUID path parameter or trusted identity"},
    },
)
async def remove_role_endpoint(
    server_id: UUID,
    membership_id: UUID,
    role_id: UUID,
    user_id: CurrentUserId,
    session: DbSession,
    response: Response,
) -> MemberRoleResponse:
    """Delegate the bodyless removal and return only after its transaction commits."""
    result = await remove_role(session, user_id, server_id, membership_id, role_id)
    response.headers["Cache-Control"] = "no-store"
    return result


@router.put(
    "/{server_id}/roles/{role_id}/permissions",
    response_model=RoleResponse,
    summary="Replace a server role's explicit permissions",
    description=(
        "Replace the complete explicit grant set for an existing role; an empty list "
        "removes every grant. Supply the current positive role version, which changes "
        "once for a real replacement and conflicts when stale, including on a no-op. "
        "Current owners and administrators may choose any allowlisted set. A "
        "manage_roles-only member must already hold every current and desired grant. "
        "Removing administrator is rejected when the actor's current membership is "
        "assigned the target role, including for owners and other administrators. "
        "A committed edit advances the server access version and stages one asynchronous "
        "invalidation event; fresh Servers access queries use the committed grants, "
        "while broker delivery and client refresh are not guaranteed by this response. "
        "Successes and expected errors use Cache-Control: no-store."
    ),
    responses={
        401: {"description": "Invalid trusted user identity"},
        403: {"description": "Missing required permission"},
        404: {"description": "Server not found or role not found"},
        409: {"description": "Role version conflict or own administrator guard"},
        422: {"description": "Invalid body or server/role UUID"},
    },
)
async def replace_role_permissions_endpoint(
    server_id: UUID,
    role_id: UUID,
    body: ReplaceRolePermissionsRequest,
    user_id: CurrentUserId,
    session: DbSession,
    response: Response,
) -> RoleResponse:
    """Delegate the protected replacement and keep its member-specific result private."""
    result = await replace_role_permissions(session, user_id, server_id, role_id, body)
    response.headers["Cache-Control"] = "no-store"
    return result


@router.get(
    "/{server_id}",
    response_model=ServerNavigationResponse,
    summary="Get accessible server navigation data",
    description=(
        "Return the server and channel data needed for navigation when the "
        "authenticated user is a current member."
    ),
    responses={404: {"description": "Server not found"}},
)
async def get_server_navigation_endpoint(
    server_id: UUID,
    user_id: CurrentUserId,
    session: DbSession,
    response: Response,
) -> ServerNavigationResponse:
    """Keep member navigation and its current permission hint out of caches."""
    result = await get_server_navigation(session, user_id, server_id)
    response.headers["Cache-Control"] = "no-store"
    return result


@router.post(
    "/{server_id}/categories",
    response_model=CategoryDetailResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create a server category",
    description=(
        "Create a category for an owner or member with manage_channels or "
        "administrator. General remains the null category_id channel grouping."
    ),
    responses={
        403: {"description": "Missing required permission"},
        404: {"description": "Server not found"},
        409: {"description": "Category name already exists in this server"},
    },
)
async def create_category_endpoint(
    server_id: UUID,
    body: CreateCategoryRequest,
    user_id: CurrentUserId,
    session: DbSession,
) -> CategoryDetailResponse:
    """Create one category through Servers' current authorization boundary."""
    return await create_category(session, user_id, server_id, body)


@router.post(
    "/{server_id}/channels",
    response_model=ChannelDetailResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create a new channel",
    description=(
        "Create text or voice channel metadata for an authorized member. "
        "Rejects invalid names, duplicate names within the same category scope, "
        "and unauthorized requests."
    ),
    responses={
        403: {"description": "Missing required permission"},
        404: {"description": "Server or category not found"},
        409: {"description": "Channel name already exists in this scope"},
    },
)
async def create_channel_endpoint(
    server_id: UUID,
    body: CreateChannelRequest,
    user_id: CurrentUserId,
    session: DbSession,
) -> ChannelDetailResponse:
    """Create a channel within the specified server."""
    return await create_channel(session, user_id, server_id, body)


@router.patch(
    "/{server_id}/channels/{channel_id}",
    response_model=ChannelDetailResponse,
    summary="Update channel metadata",
    description=(
        "Update a channel name, topic, and/or category for an authorized member. "
        "An omitted category_id preserves placement; null moves the channel to "
        "General. The supplied version prevents silently overwriting a concurrent change."
    ),
    responses={
        403: {"description": "Missing required permission"},
        404: {"description": "Server, channel, or category not found"},
        409: {"description": "Duplicate name or stale channel version"},
    },
)
async def update_channel_endpoint(
    server_id: UUID,
    channel_id: UUID,
    body: UpdateChannelRequest,
    user_id: CurrentUserId,
    session: DbSession,
) -> ChannelDetailResponse:
    """Update a channel after authorization and version validation."""
    return await update_channel(session, user_id, server_id, channel_id, body)


@router.delete(
    "/{server_id}/channels/{channel_id}",
    response_model=ChannelDeletionResponse,
    summary="Delete a channel",
    description=(
        "Fence a channel for deletion after explicit name confirmation and "
        "authorization.  The channel is removed immediately; asynchronous "
        "cleanup by downstream services is tracked via a retained tombstone."
    ),
    responses={
        403: {"description": "Missing required permission"},
        404: {"description": "Server or channel not found"},
        409: {"description": "Channel name confirmation does not match"},
    },
)
async def delete_channel_endpoint(
    server_id: UUID,
    channel_id: UUID,
    body: DeleteChannelRequest,
    user_id: CurrentUserId,
    session: DbSession,
) -> ChannelDeletionResponse:
    """Delete a channel after authorization and explicit confirmation."""
    return await delete_channel(session, user_id, server_id, channel_id, body)


Moderation = Annotated[ModerationService, Depends(get_moderation_service)]


@router.get(
    "/{server_id}/moderation/members",
    response_model=ModeratableMemberPageResponse,
    summary="List current members the requester may temporarily moderate",
    responses={
        403: {"description": "Missing required permission or hierarchy"},
        404: {"description": "Member moderation unavailable"},
    },
)
async def list_moderatable_members_endpoint(
    server_id: UUID,
    query: Annotated[ModeratableMemberPageQuery, Query()],
    user_id: CurrentUserId,
    moderation: Moderation,
    response: Response,
) -> ModeratableMemberPageResponse:
    """Return only live eligible targets and minimal effective-mute state."""
    access_version, members, next_cursor = await moderation.list_members(
        server_id, user_id, query.limit, query.cursor
    )
    response.headers["Cache-Control"] = "no-store"
    return ModeratableMemberPageResponse(
        server_id=server_id,
        access_version=str(access_version),
        members=[
            {
                "membership_id": member.membership_id,
                "user_id": member.user_id,
                "current_mute": (
                    {"id": member.current_mute.id, "expires_at": member.current_mute.expires_at}
                    if member.current_mute is not None
                    else None
                ),
            }
            for member in members
        ],
        next_cursor=next_cursor,
    )


@router.post(
    "/{server_id}/members/{membership_id}/mutes",
    response_model=MemberMuteResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Temporarily restrict a member's send and speak permissions",
    responses={
        200: {"description": "Existing result for the same request identity"},
        403: {"description": "Missing required permission or hierarchy"},
        404: {"description": "Member mute unavailable"},
        409: {"description": "Member already has an active mute"},
        422: {"description": "Invalid request or expiry"},
    },
)
async def apply_member_mute_endpoint(
    server_id: UUID,
    membership_id: UUID,
    body: CreateMemberMuteRequest,
    user_id: CurrentUserId,
    moderation: Moderation,
    response: Response,
) -> MemberMuteResponse:
    """Return only after mute state, access version, and event intent commit."""
    result, created = await moderation.apply(
        server_id,
        user_id,
        membership_id,
        request_id=body.request_id,
        expires_at=body.expires_at,
        reason=body.reason,
    )
    response.status_code = 201 if created else 200
    response.headers["Cache-Control"] = "no-store"
    return MemberMuteResponse.model_validate(result)


@router.get(
    "/{server_id}/members/{membership_id}/mutes/current",
    response_model=MemberMuteResponse,
    summary="Read the member's current effective mute",
    responses={
        403: {"description": "Missing required permission or hierarchy"},
        404: {"description": "Member mute unavailable"},
    },
)
async def get_current_member_mute_endpoint(
    server_id: UUID,
    membership_id: UUID,
    user_id: CurrentUserId,
    moderation: Moderation,
    response: Response,
) -> MemberMuteResponse:
    """Recheck moderator authority and database-time expiry on every request."""
    result = await moderation.current(server_id, user_id, membership_id)
    response.headers["Cache-Control"] = "no-store"
    return MemberMuteResponse.model_validate(result)


@router.delete(
    "/{server_id}/members/{membership_id}/mutes/{mute_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Revoke one retained member mute",
    responses={
        403: {"description": "Missing required permission or hierarchy"},
        404: {"description": "Member mute unavailable"},
    },
)
async def revoke_member_mute_endpoint(
    server_id: UUID,
    membership_id: UUID,
    mute_id: UUID,
    user_id: CurrentUserId,
    moderation: Moderation,
) -> Response:
    """Acknowledge only a committed revoke or authorized idempotent replay."""
    await moderation.revoke(server_id, user_id, membership_id, mute_id)
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


Invitations = Annotated[InvitationService, Depends(get_invitation_service)]


@router.post(
    "/invitations/redeem",
    response_model=InvitationJoinResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Join a server through a valid invitation",
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "application/json": {"schema": RedeemInvitationRequest.model_json_schema()}
            },
        }
    },
)
async def redeem_invitation_endpoint(
    request: Request,
    user_id: CurrentUserId,
    invitations: Invitations,
    response: Response,
) -> InvitationJoinResponse:
    """Parse the secret without letting validation errors echo request input.

    FastAPI's default request-body error includes invalid input values, which
    could include this bearer. The explicit boundary returns the same safe error
    for malformed bodies as for unusable invitations. Success follows commit.
    """
    try:
        body = RedeemInvitationRequest.model_validate(await request.json())
    except (ValueError, UnicodeDecodeError, ValidationError):
        raise InvitationUnavailableError from None
    result = await invitations.redeem(user_id, body.token)
    response.status_code = 201 if result.joined else 200
    response.headers["Cache-Control"] = "no-store"
    return InvitationJoinResponse.model_validate(result)


@router.post(
    "/{server_id}/invitations",
    response_model=CreatedInvitationResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create an invitation and reveal its link once",
)
async def create_invitation_endpoint(
    server_id: UUID,
    body: CreateInvitationRequest,
    user_id: CurrentUserId,
    invitations: Invitations,
    response: Response,
) -> CreatedInvitationResponse:
    """Return the committed link without caching or deriving its origin from this request."""
    result = await invitations.create(
        server_id,
        user_id,
        expires_at=body.expires_at,
        max_uses=body.max_uses,
    )
    response.headers["Cache-Control"] = "no-store"
    return CreatedInvitationResponse.model_validate(result)


@router.get(
    "/{server_id}/invitations",
    response_model=InvitationPageResponse,
    summary="List active invitations the caller may revoke",
)
async def list_invitations_endpoint(
    server_id: UUID,
    query: Annotated[InvitationPageRequest, Query()],
    user_id: CurrentUserId,
    invitations: Invitations,
    response: Response,
) -> InvitationPageResponse:
    """Expose a bounded metadata page, never a recoverable bearer or token hash."""
    result = await invitations.list_active(
        server_id,
        user_id,
        limit=query.limit,
        cursor=query.cursor,
    )
    response.headers["Cache-Control"] = "no-store"
    return InvitationPageResponse.model_validate(result)


@router.delete(
    "/{server_id}/invitations/{invitation_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Revoke an invitation without removing existing members",
)
async def revoke_invitation_endpoint(
    server_id: UUID,
    invitation_id: UUID,
    user_id: CurrentUserId,
    invitations: Invitations,
) -> Response:
    """Acknowledge only a committed revocation, including authorized repeated calls."""
    await invitations.revoke(server_id, user_id, invitation_id)
    return Response(status_code=204, headers={"Cache-Control": "no-store"})
