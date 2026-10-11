"""Ban-only readers enumerate identities without gaining privileged role metadata.

These tests reuse the current member-read fixtures and assertions. Independent
committed writes simulate interpage authority, revision, and incarnation changes;
read-only snapshots must neither hide those changes on fresh reads nor write data.
"""

import base64
import json
from dataclasses import replace
from datetime import UTC, datetime
from uuid import uuid4

import pytest
import pytest_asyncio
from sqlalchemy import delete, update

from app.db.session import create_session_factory
from app.modules.community import schemas
from app.modules.community.models import Membership, MembershipRole, Role, RolePermission, Server
from tests.integration.test_member_reads import complete, denied, identity, read

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture
async def ban_community(runtime_engine, assignment_community):
    c = assignment_community
    c.ban_only = uuid4()
    async with create_session_factory(runtime_engine).begin() as session:
        role = Role(server_id=c.server_id, name="Ban only", hierarchy_position=21)
        membership = Membership(server_id=c.server_id, user_id=c.ban_only)
        session.add_all([role, membership])
        await session.flush()
        session.add(RolePermission(role_id=role.id, permission="ban_members"))
        session.add(
            MembershipRole(server_id=c.server_id, membership_id=membership.id, role_id=role.id)
        )
        # This member has no explicit assignments, including no default role.
        await session.execute(
            delete(MembershipRole).where(
                MembershipRole.membership_id == c.memberships[c.named_admin]
            )
        )
        c.ban_role = role.id
        c.memberships[c.ban_only] = membership.id
    return c


@pytest.mark.parametrize(
    ("actor", "roster_allowed", "roles_allowed", "ban_hint"),
    [
        ("owner", True, True, True),
        ("administrator", True, True, True),
        ("manager", True, True, False),
        ("ban_only", True, False, True),
        ("member", False, False, False),
    ],
)
async def test_authority_matrix_and_identity_only_read_only_pages(
    invitation_client,
    ban_community,
    assignment_state,
    actor,
    roster_allowed,
    roles_allowed,
    ban_hint,
):
    c = ban_community
    user = getattr(c, actor)
    before = await assignment_state(c.server_id)
    if roster_allowed:
        pages = await complete(invitation_client, c, actor=user, limit=1)
        members = [member for page in pages for member in page["members"]]
        assert {m["membership_id"] for m in members} == {str(mid) for mid in c.memberships.values()}
        assert str(c.memberships[c.named_admin]) in {m["membership_id"] for m in members}
    else:
        await denied(invitation_client, c, None, user, 403, "Missing required permission")
    target = c.memberships[c.named_admin]
    if roles_allowed:
        await read(invitation_client, c, target, user)
    else:
        await denied(
            invitation_client, c, target, user, 403, "Missing required permission", cursor="invalid"
        )
    navigation = await invitation_client.get(
        f"/api/v1/servers/{c.server_id}", headers=identity(user)
    )
    assert navigation.status_code == 200
    assert navigation.headers["Cache-Control"] == "no-store"
    assert navigation.json()["can_ban_members"] is ban_hint
    assert await assignment_state(c.server_id) == before


async def test_ban_only_cannot_read_member_by_role_or_discover_privileged_targets(
    invitation_client, ban_community
):
    c = ban_community
    for target in (c.memberships[c.member], uuid4()):
        await denied(
            invitation_client,
            c,
            target,
            c.ban_only,
            403,
            "Missing required permission",
            cursor="invalid",
        )
    for role in (c.default_role_id, uuid4()):
        response = await invitation_client.get(
            f"/api/v1/servers/{c.server_id}/roles/{role}/members",
            headers=identity(c.ban_only),
        )
        assert response.status_code == 403
        assert response.json() == {"detail": "Missing required permission"}
        assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize("change", ["grant", "assignment", "membership"])
async def test_authority_loss_precedes_continuation_and_fresh_navigation(
    runtime_engine, invitation_client, ban_community, assignment_state, change
):
    c = ban_community
    page = await read(invitation_client, c, actor=c.ban_only, limit=1)
    async with create_session_factory(runtime_engine).begin() as writer:
        if change == "grant":
            await writer.execute(delete(RolePermission).where(RolePermission.role_id == c.ban_role))
        elif change == "assignment":
            await writer.execute(
                delete(MembershipRole).where(
                    MembershipRole.membership_id == c.memberships[c.ban_only]
                )
            )
        else:
            await writer.execute(
                delete(Membership).where(Membership.id == c.memberships[c.ban_only])
            )
        await writer.execute(
            update(Server)
            .where(Server.id == c.server_id)
            .values(access_version=Server.access_version + 1)
        )
    before = await assignment_state(c.server_id)
    status = 404 if change == "membership" else 403
    detail = "Server not found" if status == 404 else "Missing required permission"
    for cursor in (page["next_cursor"], "invalid"):
        await denied(invitation_client, c, None, c.ban_only, status, detail, cursor=cursor)
    navigation = await invitation_client.get(
        f"/api/v1/servers/{c.server_id}", headers=identity(c.ban_only)
    )
    assert navigation.headers["Cache-Control"] == "no-store"
    if change == "membership":
        assert navigation.status_code == 404 and navigation.json() == {"detail": "Server not found"}
    else:
        assert navigation.status_code == 200 and navigation.json()["can_ban_members"] is False
    assert await assignment_state(c.server_id) == before


async def test_ban_only_continuation_conflicts_after_versioned_assignment_mutation(
    invitation_client, ban_community
):
    c = ban_community
    page = await read(invitation_client, c, actor=c.ban_only, limit=1)
    response = await invitation_client.put(
        f"/api/v1/servers/{c.server_id}/members/{c.memberships[c.named_admin]}/roles/{c.default_role_id}",
        headers=identity(c.owner),
    )
    assert response.status_code == 200
    await denied(
        invitation_client,
        c,
        None,
        c.ban_only,
        409,
        "Member read version conflict",
        cursor=page["next_cursor"],
    )
    await complete(invitation_client, c, actor=c.ban_only)


@pytest.mark.parametrize("scope", ["malformed", "server", "actor", "kind", "target"])
async def test_ban_only_cursor_scope_remains_enforced(invitation_client, ban_community, scope):
    c = ban_community
    first = await read(invitation_client, c, actor=c.ban_only, limit=1)
    cursor = schemas.decode_member_read_cursor(first["next_cursor"])
    changes = {
        "server": {"server_id": uuid4()},
        "actor": {"actor_membership_id": c.memberships[c.owner]},
        "kind": {"kind": "member_roles", "membership_id": c.memberships[c.member]},
        "target": {"membership_id": c.memberships[c.member]},
    }
    if scope == "malformed":
        value = "invalid"
    elif scope == "target":
        # Forge transport input; the maintained encoder correctly rejects this shape.
        prefix, encoded = first["next_cursor"].split(".", 1)
        payload = json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
        payload["membership_id"] = str(c.memberships[c.member])
        value = (
            prefix
            + "."
            + base64.urlsafe_b64encode(json.dumps(payload).encode()).decode().rstrip("=")
        )
    else:
        value = schemas.encode_member_read_cursor(replace(cursor, **changes[scope]))
    await denied(
        invitation_client, c, None, c.ban_only, 422, "Invalid member read cursor", cursor=value
    )


async def test_ban_only_removed_anchor_requires_restart_without_revision_change(
    runtime_engine, invitation_client, ban_community
):
    c = ban_community
    target = c.memberships[c.named_admin]
    async with create_session_factory(runtime_engine).begin() as writer:
        await writer.execute(
            update(Membership)
            .where(Membership.id == target)
            .values(joined_at=datetime(2020, 1, 1, tzinfo=UTC))
        )
    first = await read(invitation_client, c, actor=c.ban_only, limit=1)
    assert first["members"][0]["membership_id"] == str(target)
    async with create_session_factory(runtime_engine).begin() as writer:
        await writer.execute(delete(Membership).where(Membership.id == target))
    await denied(
        invitation_client,
        c,
        None,
        c.ban_only,
        422,
        "Invalid member read cursor",
        cursor=first["next_cursor"],
    )


async def test_ban_only_rejoin_cannot_reuse_previous_actor_incarnation(
    runtime_engine, invitation_client, ban_community
):
    c = ban_community
    first = await read(invitation_client, c, actor=c.ban_only, limit=1)
    old_membership = c.memberships[c.ban_only]
    async with create_session_factory(runtime_engine).begin() as writer:
        await writer.execute(delete(Membership).where(Membership.id == old_membership))
        replacement = Membership(server_id=c.server_id, user_id=c.ban_only)
        writer.add(replacement)
        await writer.flush()
        writer.add(
            MembershipRole(server_id=c.server_id, membership_id=replacement.id, role_id=c.ban_role)
        )
    await denied(
        invitation_client,
        c,
        None,
        c.ban_only,
        422,
        "Invalid member read cursor",
        cursor=first["next_cursor"],
    )
    await read(invitation_client, c, actor=c.ban_only)


@pytest.mark.parametrize("state", ["outsider", "suspended", "missing"])
async def test_ban_readers_retain_nondisclosing_server_denial(
    runtime_engine, invitation_client, ban_community, state
):
    c = ban_community
    if state == "suspended":
        async with create_session_factory(runtime_engine).begin() as writer:
            await writer.execute(
                update(Server)
                .where(Server.id == c.server_id)
                .values(suspended_at=datetime.now(UTC), suspended_by_user_id=c.owner)
            )
    server_id = uuid4() if state == "missing" else c.server_id
    actor = c.outsider if state == "outsider" else c.ban_only
    for suffix in ("", "/members?cursor=invalid", f"/members/{uuid4()}/roles?cursor=invalid"):
        response = await invitation_client.get(
            f"/api/v1/servers/{server_id}{suffix}", headers=identity(actor)
        )
        assert response.status_code == 404 and response.json() == {"detail": "Server not found"}
        assert response.headers["Cache-Control"] == "no-store"
