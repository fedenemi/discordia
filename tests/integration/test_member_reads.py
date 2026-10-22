"""Committed privileged pages, privacy, full grants and current-mute presentation.

Existing assignment fixtures own disposable communities and the HTTP app. Reads
must not edit their state, including audits and outbox rows; direct SQL here only
constructs identities, grants and deadlines unavailable through public setup APIs.
"""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import delete, select, update

from app.db.session import create_session_factory
from app.modules.community import schemas
from app.modules.community.models import (
    MemberMute,
    Membership,
    MembershipRole,
    RolePermission,
    Server,
)
from app.modules.community.repository import create_server_atomically
from tests.modules.community.test_member_read_schemas import (
    ELIGIBILITY,
    MEMBER_FIELDS,
    PAGE_FIELDS,
    PRESENTATION_FIELDS,
    SNAPSHOT_FIELDS,
)

pytestmark = pytest.mark.integration


def path(c, target=None):
    base = f"/api/v1/servers/{c.server_id}/members"
    return base if target is None else f"{base}/{target}/roles"


def identity(actor):
    return {"X-Discordia-User-Id": str(actor)}


async def read(client, c, target=None, actor=None, **query):
    response = await client.get(path(c, target), params=query, headers=identity(actor or c.owner))
    assert response.status_code == 200, response.text
    assert response.headers["Cache-Control"] == "no-store"
    body = response.json()
    assert set(body) == (PAGE_FIELDS if target is None else SNAPSHOT_FIELDS)
    assert body["server_id"] == str(c.server_id)
    assert type(body["access_version"]) is str
    assert 1 <= int(body["access_version"]) <= 2**63 - 1
    if target is None:
        assert all(set(item) == MEMBER_FIELDS for item in body["members"])
    else:
        assert body["membership_id"] == str(target)
        assert body["assigned_role_ids"] == sorted(set(body["assigned_role_ids"]))
        assert set(body["permission_presentation"]) == PRESENTATION_FIELDS
        assert set(body["permission_presentation"]["eligibility"]) == ELIGIBILITY
        grants = body["permission_presentation"]["explicit_grants"]
        assert grants == sorted(set(grants))
        assert len(grants) <= 11
        assert datetime.fromisoformat(
            body["permission_presentation"]["evaluated_at"]
        ).utcoffset() == (timedelta(0))
    return body


async def complete(client, c, target=None, actor=None, limit=1):
    pages, seen = [], set()
    query = {"limit": limit}
    while True:
        page = await read(client, c, target, actor, **query)
        pages.append(page)
        assert len(pages) < 100
        if page["next_cursor"] is None:
            break
        assert page["next_cursor"] not in seen
        seen.add(page["next_cursor"])
        query["cursor"] = page["next_cursor"]
    assert len({p["access_version"] for p in pages}) == 1
    return pages


async def denied(client, c, target, actor, status, detail, **query):
    response = await client.get(path(c, target), params=query, headers=identity(actor))
    assert response.status_code == status and response.json() == {"detail": detail}
    assert response.headers["Cache-Control"] == "no-store"


async def test_discovery_orders_ties_includes_zero_roles_and_does_not_write(
    runtime_engine,
    invitation_client,
    assignment_community,
    assignment_state,
):
    c = assignment_community
    factory = create_session_factory(runtime_engine)
    joined = datetime(2026, 1, 1, tzinfo=UTC)
    async with factory.begin() as session:
        await session.execute(
            update(Membership).where(Membership.server_id == c.server_id).values(joined_at=joined)
        )
    before = await assignment_state(c.server_id)
    pages = await complete(invitation_client, c)
    members = [member for page in pages for member in page["members"]]
    expected = sorted(c.memberships.items(), key=lambda pair: pair[1])
    assert members == [{"membership_id": str(m), "user_id": str(u)} for u, m in expected]
    assert len(members) == len({m["membership_id"] for m in members})
    empty_member = c.memberships[c.named_admin]
    empty = await read(invitation_client, c, empty_member)
    # Its explicitly assigned zero-grant role is returned; the default is never manufactured.
    assert empty["assigned_role_ids"] == [str(c.roles["Admin"])]
    assert empty["permission_presentation"]["explicit_grants"] == []
    async with factory.begin() as session:
        await session.execute(
            delete(MembershipRole).where(MembershipRole.membership_id == empty_member)
        )
    zero_before = await assignment_state(c.server_id)
    zero = await read(invitation_client, c, empty_member)
    assert zero["assigned_role_ids"] == [] and zero["next_cursor"] is None
    assert not any(zero["permission_presentation"]["eligibility"].values())
    assert await assignment_state(c.server_id) == zero_before
    # The earlier read-only sequence also left all audit/version/intent state untouched.
    assert {k: v for k, v in before.items() if k != "assignments"} == {
        k: v for k, v in zero_before.items() if k != "assignments"
    }


async def test_partial_ids_have_full_union_and_terminal_page_is_only_its_own_ids(
    invitation_client,
    assignment_community,
    assignment_state,
):
    c = assignment_community
    before = await assignment_state(c.server_id)
    pages = await complete(invitation_client, c, c.memberships[c.manager])
    assert len(pages) == 3 and all(len(p["assigned_role_ids"]) == 1 for p in pages)
    ids = [i for page in pages for i in page["assigned_role_ids"]]
    assert ids == sorted(str(c.roles[n]) for n in ("Manager", "Voice", "Text"))
    assert pages[-1]["assigned_role_ids"] != ids
    expected = [
        "connect_voice",
        "create_invites",
        "manage_roles",
        "send_messages",
        "speak",
        "view_channels",
    ]
    for page in pages:
        assert page["user_id"] == str(c.manager)
        assert page["permission_presentation"]["explicit_grants"] == expected
        assert page["permission_presentation"]["eligibility"]["speak"] is True
    assert await assignment_state(c.server_id) == before


@pytest.mark.parametrize("actor", ["owner", "administrator", "manager"])
async def test_manager_reads_above_delegation_ceiling(
    invitation_client, assignment_community, actor
):
    c = assignment_community
    # The limited manager lacks administrator and may still inspect that target's metadata.
    response = await read(invitation_client, c, c.memberships[c.administrator], getattr(c, actor))
    assert response["permission_presentation"]["explicit_grants"] == ["administrator"]
    assert response["permission_presentation"]["is_administrator"] is True
    assert all(response["permission_presentation"]["eligibility"].values())
    await read(invitation_client, c, actor=getattr(c, actor))


@pytest.mark.parametrize("target", [None, "missing"])
@pytest.mark.parametrize(
    ("actor", "status", "detail"),
    [
        ("member", 403, "Missing required permission"),
        ("channel_manager", 403, "Missing required permission"),
        ("outsider", 404, "Server not found"),
    ],
)
async def test_authority_precedes_protected_cursor_and_target(
    invitation_client,
    assignment_community,
    target,
    actor,
    status,
    detail,
):
    c = assignment_community
    await denied(
        invitation_client,
        c,
        None if target is None else uuid4(),
        getattr(c, actor),
        status,
        detail,
        cursor="invalid",
    )


@pytest.mark.parametrize("endpoint", ["members", "roles"])
@pytest.mark.parametrize("state", ["missing", "suspended", "actor_departed"])
async def test_active_membership_hides_inaccessible_server(
    runtime_engine,
    invitation_client,
    assignment_community,
    endpoint,
    state,
):
    c = assignment_community
    actor = c.manager
    async with create_session_factory(runtime_engine).begin() as session:
        if state == "suspended":
            await session.execute(
                update(Server)
                .where(Server.id == c.server_id)
                .values(
                    suspended_at=datetime.now(UTC),
                    suspended_by_user_id=c.owner,
                )
            )
        elif state == "actor_departed":
            await session.execute(delete(Membership).where(Membership.id == c.memberships[actor]))
    if state == "missing":
        c.server_id = uuid4()
    await denied(
        invitation_client,
        c,
        None if endpoint == "members" else uuid4(),
        actor,
        404,
        "Server not found",
        cursor="invalid",
    )


async def test_foreign_missing_and_departed_targets_never_resolve_to_rejoin(
    runtime_engine,
    invitation_client,
    assignment_community,
):
    c = assignment_community
    async with create_session_factory(runtime_engine).begin() as session:
        other = await create_server_atomically(
            session,
            name="Foreign read",
            icon_url=None,
            user_id=c.owner,
            request_id=uuid4(),
        )
        c.cleanup_server_ids.add(other.server.id)
        old = c.memberships[c.named_admin]
        await session.execute(delete(Membership).where(Membership.id == old))
        replacement = Membership(server_id=c.server_id, user_id=c.named_admin)
        session.add(replacement)
        await session.flush()
        new = replacement.id
    for target in (uuid4(), old, other.server.owner_membership_id):
        await denied(invitation_client, c, target, c.owner, 404, "Member not found")
    response = await read(invitation_client, c, new)
    assert response["user_id"] == str(c.named_admin) and response["assigned_role_ids"] == []


@pytest.mark.parametrize("version", [1, 2**53, 2**63 - 1])
async def test_bigint_versions_and_continuations_remain_exact(
    runtime_engine,
    invitation_client,
    assignment_community,
    version,
):
    c = assignment_community
    async with create_session_factory(runtime_engine).begin() as session:
        await session.execute(
            update(Server).where(Server.id == c.server_id).values(access_version=version)
        )
    for target in (None, c.memberships[c.manager]):
        pages = await complete(invitation_client, c, target)
        assert all(p["access_version"] == str(version) for p in pages)
        for page in pages[:-1]:
            decoded = schemas.decode_member_read_cursor(page["next_cursor"])
            assert decoded.access_version == str(version)


@pytest.mark.parametrize("endpoint", ["members", "roles"])
async def test_cursor_reuse_checks_endpoint_server_actor_target_and_scoped_anchor(
    invitation_client,
    assignment_community,
    endpoint,
):
    c = assignment_community
    target = None if endpoint == "members" else c.memberships[c.manager]
    first = await read(invitation_client, c, target, limit=1)
    encoded = first["next_cursor"]
    decoded = schemas.decode_member_read_cursor(encoded)
    for change in [
        {"server_id": uuid4()},
        {"actor_membership_id": uuid4()},
        {"anchor_id": uuid4()},
    ]:
        await denied(
            invitation_client,
            c,
            target,
            c.owner,
            422,
            "Invalid member read cursor",
            cursor=schemas.encode_member_read_cursor(replace(decoded, **change)),
        )
    await denied(
        invitation_client,
        c,
        target,
        c.administrator,
        422,
        "Invalid member read cursor",
        cursor=encoded,
    )
    if target is not None:
        await denied(
            invitation_client,
            c,
            c.memberships[c.owner],
            c.owner,
            422,
            "Invalid member read cursor",
            cursor=encoded,
        )
    other_target = c.memberships[c.manager] if target is None else None
    await denied(
        invitation_client,
        c,
        other_target,
        c.owner,
        422,
        "Invalid member read cursor",
        cursor=encoded,
    )


@pytest.mark.parametrize("version", ["0", "01", "+1", "-1", "1.0", " 1", "1 ", str(2**63)])
async def test_invalid_wire_cursor_revisions_are_422(
    invitation_client,
    assignment_community,
    version,
):
    import base64
    import json

    c = assignment_community
    first = await read(invitation_client, c, limit=1)
    prefix, value = first["next_cursor"].split(".", 1)
    payload = json.loads(base64.urlsafe_b64decode(value + "=" * (-len(value) % 4)))
    payload["access_version"] = version
    encoded = (
        prefix + "." + base64.urlsafe_b64encode(json.dumps(payload).encode()).decode().rstrip("=")
    )
    await denied(
        invitation_client, c, None, c.owner, 422, "Invalid member read cursor", cursor=encoded
    )


@pytest.mark.parametrize("endpoint", ["members", "roles"])
async def test_existing_foreign_anchor_cannot_be_resolved_globally(
    runtime_engine,
    invitation_client,
    assignment_community,
    endpoint,
):
    c = assignment_community
    target = None if endpoint == "members" else c.memberships[c.manager]
    page = await read(invitation_client, c, target, limit=1)
    decoded = schemas.decode_member_read_cursor(page["next_cursor"])
    async with create_session_factory(runtime_engine).begin() as writer:
        other = await create_server_atomically(
            writer,
            name="Foreign anchor",
            icon_url=None,
            user_id=c.owner,
            request_id=uuid4(),
        )
        c.cleanup_server_ids.add(other.server.id)
    anchor = other.server.owner_membership_id if target is None else other.server.default_role_id
    encoded = schemas.encode_member_read_cursor(replace(decoded, anchor_id=anchor))
    await denied(
        invitation_client, c, target, c.owner, 422, "Invalid member read cursor", cursor=encoded
    )


async def test_removed_assignment_anchor_cannot_reuse_retained_role_row(
    runtime_engine,
    invitation_client,
    assignment_community,
):
    c = assignment_community
    target = c.memberships[c.manager]
    page = await read(invitation_client, c, target, limit=1)
    anchor = schemas.decode_member_read_cursor(page["next_cursor"]).anchor_id
    async with create_session_factory(runtime_engine).begin() as writer:
        await writer.execute(
            delete(MembershipRole).where(
                MembershipRole.server_id == c.server_id,
                MembershipRole.membership_id == target,
                MembershipRole.role_id == anchor,
            )
        )
    await denied(
        invitation_client,
        c,
        target,
        c.owner,
        422,
        "Invalid member read cursor",
        cursor=page["next_cursor"],
    )


async def test_missing_discovery_anchor_requires_restart_even_with_equal_revision(
    runtime_engine,
    invitation_client,
    assignment_community,
):
    c = assignment_community
    # Keep both the owner and the reading actor present while removing an anchor.
    protected = {c.memberships[c.owner], c.memberships[c.administrator]}
    for limit in range(1, len(c.memberships)):
        first = await read(invitation_client, c, actor=c.administrator, limit=limit)
        anchor = schemas.decode_member_read_cursor(first["next_cursor"]).anchor_id
        if anchor not in protected:
            break
    else:
        raise AssertionError("The fixture must provide a removable discovery anchor")
    async with create_session_factory(runtime_engine).begin() as session:
        await session.execute(delete(Membership).where(Membership.id == anchor))
    await denied(
        invitation_client,
        c,
        None,
        c.administrator,
        422,
        "Invalid member read cursor",
        cursor=first["next_cursor"],
    )


@pytest.mark.parametrize("endpoint", ["members", "roles"])
async def test_actor_rejoin_cannot_reuse_previous_incarnation_cursor(
    runtime_engine,
    invitation_client,
    assignment_community,
    endpoint,
):
    c = assignment_community
    factory = create_session_factory(runtime_engine)
    target = None if endpoint == "members" else c.memberships[c.manager]
    # Target another stable membership so its departure cannot mask actor-cursor rejection.
    if endpoint == "roles":
        target = c.memberships[c.named_admin]
        async with factory.begin() as writer:
            for name in ("Voice", "Text"):
                writer.add(
                    MembershipRole(
                        server_id=c.server_id, membership_id=target, role_id=c.roles[name]
                    )
                )
    first = await read(invitation_client, c, target, c.manager, limit=1)
    old_actor = c.memberships[c.manager]
    async with factory.begin() as writer:
        await writer.execute(delete(Membership).where(Membership.id == old_actor))
        new = Membership(server_id=c.server_id, user_id=c.manager)
        writer.add(new)
        await writer.flush()
        writer.add(
            MembershipRole(server_id=c.server_id, membership_id=new.id, role_id=c.roles["Manager"])
        )
    await denied(
        invitation_client,
        c,
        target,
        c.manager,
        422,
        "Invalid member read cursor",
        cursor=first["next_cursor"],
    )
    # Fresh discovery can succeed after authority is re-established on the new ID.
    fresh = await read(invitation_client, c, actor=c.manager)
    assert str(old_actor) not in {m["membership_id"] for m in fresh["members"]}
    assert str(new.id) in {m["membership_id"] for m in fresh["members"]}


@pytest.mark.parametrize("member", ["owner", "administrator", "manager", "named_admin"])
@pytest.mark.parametrize("mute", ["active", "revoked", "expired", "none"])
async def test_presentation_owner_admin_bypass_visibility_and_mute(
    runtime_engine,
    invitation_client,
    assignment_community,
    member,
    mute,
):
    c = assignment_community
    target = c.memberships[getattr(c, member)]
    now = datetime.now(UTC)
    if mute != "none":
        async with create_session_factory(runtime_engine).begin() as session:
            session.add(
                MemberMute(
                    server_id=c.server_id,
                    membership_id=target,
                    created_by_user_id=c.owner,
                    request_id=uuid4(),
                    reason="Private moderation reason",
                    created_at=now - timedelta(hours=2),
                    expires_at=now + timedelta(hours=1)
                    if mute != "expired"
                    else now - timedelta(hours=1),
                    revoked_at=now if mute == "revoked" else None,
                    revoked_by_user_id=c.owner if mute == "revoked" else None,
                )
            )
    result = await read(invitation_client, c, target)
    p = result["permission_presentation"]
    assert p["scope"] == "server" and p["is_owner"] is (member == "owner")
    assert p["is_administrator"] is (member == "administrator")
    bypass = member in {"owner", "administrator"}
    grants = set(p["explicit_grants"])
    restricted = mute == "active"
    assert p["restricted_permissions"] == (["send_messages", "speak"] if restricted else [])
    assert (p["mute_expires_at"] is not None) is restricted
    for permission in ELIGIBILITY:
        eligible = bypass or permission in grants
        if permission in {
            "send_messages",
            "connect_voice",
            "speak",
            "manage_messages",
            "add_reactions",
        }:
            eligible = eligible and (bypass or "view_channels" in grants)
        if permission in {"send_messages", "speak"} and restricted:
            eligible = False
        assert p["eligibility"][permission] is eligible
    assert "Private moderation reason" not in str(result)


async def test_visibility_prerequisite_can_come_from_another_role(
    runtime_engine,
    invitation_client,
    assignment_community,
):
    c = assignment_community
    target = c.memberships[c.named_admin]
    async with create_session_factory(runtime_engine).begin() as session:
        session.add(
            MembershipRole(server_id=c.server_id, membership_id=target, role_id=c.roles["Voice"])
        )
        session.add(
            MembershipRole(
                server_id=c.server_id, membership_id=target, role_id=c.roles["Moderation"]
            )
        )
    p = (await read(invitation_client, c, target))["permission_presentation"]
    assert {"connect_voice", "speak", "manage_messages"} <= set(p["explicit_grants"])
    assert not any(p["eligibility"][name] for name in ("connect_voice", "speak", "manage_messages"))
    async with create_session_factory(runtime_engine).begin() as session:
        session.add(
            MembershipRole(server_id=c.server_id, membership_id=target, role_id=c.roles["Visible"])
        )
    p = (await read(invitation_client, c, target))["permission_presentation"]
    assert all(p["eligibility"][name] for name in ("connect_voice", "speak", "manage_messages"))


async def test_selected_member_read_accepts_the_full_permission_union(
    runtime_engine,
    invitation_client,
    assignment_community,
):
    c = assignment_community
    target = c.memberships[c.named_admin]
    grants = ELIGIBILITY | {"administrator"}
    async with create_session_factory(runtime_engine).begin() as session:
        role_id = c.roles["Visible"]
        existing = set(
            await session.scalars(
                select(RolePermission.permission).where(RolePermission.role_id == role_id)
            )
        )
        session.add_all(
            [
                RolePermission(role_id=role_id, permission=permission)
                for permission in grants - existing
            ]
        )
        session.add(MembershipRole(server_id=c.server_id, membership_id=target, role_id=role_id))
    p = (await read(invitation_client, c, target))["permission_presentation"]
    assert p["explicit_grants"] == sorted(grants)
    assert len(p["explicit_grants"]) == 11
    assert all(p["eligibility"].values())


async def test_ordinary_member_reads_only_own_roles_without_management_grants(
    invitation_client, assignment_community, assignment_state
):
    c = assignment_community
    own = c.memberships[c.named_admin]
    before = await assignment_state(c.server_id)
    snapshot = await read(invitation_client, c, own, actor=c.named_admin)
    assert snapshot["assigned_role_ids"] == [str(c.roles["Admin"])]
    assert snapshot["permission_presentation"]["explicit_grants"] == []
    for target in [None, c.memberships[c.owner]]:
        await denied(
            invitation_client, c, target, c.named_admin, 403, "Missing required permission"
        )
    assert await assignment_state(c.server_id) == before
