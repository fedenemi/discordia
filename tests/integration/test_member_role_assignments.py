"""Committed assignment policy, fresh access and assignment/counter/intent atomicity.

CA1 and CA2 are observed through the real HTTP and internal decision boundaries.
CA3 uses safe denials and independent committed snapshots, including checked
no-ops. The existing session boundary controls failures; production injection
or a second permission evaluator is unnecessary.
"""

from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import create_session_factory
from app.modules.community import roles
from app.modules.community.models import (
    CommunityOutbox,
    Membership,
    MembershipRole,
    Server,
)
from app.modules.community.repository import create_server_atomically

pytestmark = pytest.mark.integration
FIELDS = {"server_id", "membership_id", "role_id", "assigned", "access_version"}


def identity(actor):
    return {"X-Discordia-User-Id": str(actor), "X-Discordia-Is-Staff": "true"}


def path(c, membership_id, role_id):
    return f"/api/v1/servers/{c.server_id}/members/{membership_id}/roles/{role_id}"


async def command(client, c, actor, membership_id, role_id, method="PUT"):
    result = await client.request(method, path(c, membership_id, role_id), headers=identity(actor))
    assert result.status_code == 200
    assert result.headers["Cache-Control"] == "no-store"
    body = result.json()
    assert set(body) == FIELDS
    assert body["server_id"] == str(c.server_id)
    assert body["membership_id"] == str(membership_id)
    assert body["role_id"] == str(role_id)
    assert body["assigned"] is (method == "PUT")
    assert type(body["access_version"]) is int and 0 < body["access_version"] < 2**63
    return body


def assert_transition(before, after, c, actor, membership_id, role_id, assigned):
    """Require exactly the requested pair delta and one durable server-scoped intent."""
    for key in ("roles", "permissions", "default_role_id", "memberships"):
        assert after[key] == before[key]
    pair = (membership_id, role_id)
    old = [row for row in before["assignments"] if tuple(row[:2]) != pair]
    retained = [row for row in after["assignments"] if tuple(row[:2]) != pair]
    assert retained == old
    changed = [row for row in after["assignments"] if tuple(row[:2]) == pair]
    assert len(changed) == int(assigned)
    if assigned:
        assert changed[0].assigned_by_user_id == actor
        assert changed[0].assigned_at.tzinfo is not None
    assert after["access_version"] == before["access_version"] + 1
    assert after["intents"][:-1] == before["intents"]
    assert len(after["intents"]) == len(before["intents"]) + 1
    event = after["intents"][-1]
    assert isinstance(event.id, UUID)
    assert event.server_id == c.server_id
    assert event.access_version == after["access_version"]
    assert event.published_at is None and event.failed_at is None and event.attempt_count == 0
    assert event.created_at.utcoffset().total_seconds() == 0
    assert set(event.payload) == {"server_id", "access_version", "actor_id", "changed_at"}
    assert event.payload["server_id"] == str(c.server_id)
    assert event.payload["actor_id"] == str(actor)
    assert type(event.payload["access_version"]) is int
    assert event.payload["access_version"] == event.access_version
    changed_at = event.payload["changed_at"]
    assert changed_at.endswith("Z")
    parsed = datetime.fromisoformat(changed_at)
    assert parsed.utcoffset().total_seconds() == 0
    assert parsed.isoformat().replace("+00:00", "Z") == changed_at
    assert {row.id for row in after["outbox"]} - {row.id for row in before["outbox"]} == {event.id}
    assert [row for row in after["outbox"] if row.id != event.id] == before["outbox"]


async def access(client, internal, c, actor, kind, permission, allowed, version=None):
    result = await client.post(
        "/internal/v1/channel-access-decisions",
        headers={internal.service_auth_header: internal.service_credential.get_secret_value()},
        json={
            "server_id": str(c.server_id),
            "user_id": str(actor),
            "channel_id": str(c.channels[kind]),
            "permission": permission,
        },
    )
    assert result.status_code == (200 if allowed else 404)
    if allowed:
        body = result.json()
        assert body["allowed"] is True
        assert body["membership_id"] == str(c.memberships[actor])
        assert body["access_version"] == version
        assert body["text_channel"] is (kind == "text")
    else:
        assert result.json() == {"allowed": False}


@pytest.mark.parametrize("actor_name", ["owner", "administrator", "manager"])
@pytest.mark.parametrize("method", ["PUT", "DELETE"])
async def test_service_owner_admin_and_split_union_manager_policy(
    runtime_engine, assignment_community, assignment_state, actor_name, method
):
    c = assignment_community
    factory = create_session_factory(runtime_engine)
    target, role = c.memberships[c.named_admin], c.default_role_id
    if actor_name == "owner":
        async with factory.begin() as session:
            await session.execute(
                delete(MembershipRole).where(MembershipRole.membership_id == c.memberships[c.owner])
            )
    if method == "DELETE":
        async with factory() as session:
            await roles.assign_role(session, c.owner, c.server_id, target, role)
    before = await assignment_state(c.server_id)
    actor = getattr(c, actor_name)
    async with factory() as session:
        operation = roles.assign_role if method == "PUT" else roles.remove_role
        result = await operation(session, actor, c.server_id, target, role)
        assert not session.in_transaction(), "Service returned before committing"
    after = await assignment_state(c.server_id)
    assert result.model_dump(mode="json") == {
        "server_id": str(c.server_id),
        "membership_id": str(target),
        "role_id": str(role),
        "assigned": method == "PUT",
        "access_version": after["access_version"],
    }
    assert_transition(before, after, c, actor, target, role, method == "PUT")


async def test_api_created_nondefault_role_grants_text_voice_and_loses_them_on_removal(
    assignment_client, assignment_internal_settings, assignment_community, assignment_state
):
    c = assignment_community
    created = await assignment_client.post(
        f"/api/v1/servers/{c.server_id}/roles",
        json={"name": "Assignable from catalog"},
        headers=identity(c.owner),
    )
    assert created.status_code == 201 and created.json()["is_default"] is False
    role = UUID(created.json()["id"])
    target = c.memberships[c.named_admin]
    before = await assignment_state(c.server_id)
    for kind, permission in [("text", "send_messages"), ("voice", "connect_voice")]:
        await access(
            assignment_client,
            assignment_internal_settings,
            c,
            c.named_admin,
            kind,
            permission,
            False,
        )
    for method in ("PUT", "DELETE"):
        body = await command(assignment_client, c, c.owner, target, role, method)
        after = await assignment_state(c.server_id)
        assert_transition(before, after, c, c.owner, target, role, method == "PUT")
        assert body["access_version"] == after["access_version"]
        for kind, permission in [("text", "send_messages"), ("voice", "connect_voice")]:
            await access(
                assignment_client,
                assignment_internal_settings,
                c,
                c.named_admin,
                kind,
                permission,
                method == "PUT",
                body["access_version"],
            )
        # Neither ownership nor ordinary grants convert text to voice or voice to text.
        for actor in (c.owner, c.named_admin):
            await access(
                assignment_client,
                assignment_internal_settings,
                c,
                actor,
                "text",
                "connect_voice",
                False,
            )
            await access(
                assignment_client,
                assignment_internal_settings,
                c,
                actor,
                "voice",
                "manage_messages",
                False,
            )
        await access(
            assignment_client,
            assignment_internal_settings,
            c,
            c.owner,
            "text",
            "manage_messages",
            True,
            body["access_version"],
        )
        assert await assignment_state(c.server_id) == after, "Reading rewrote durable intent"
        before = after


async def test_removal_retains_overlap_and_cross_role_visibility_without_implicit_default(
    assignment_client, assignment_internal_settings, assignment_community, assignment_state
):
    c = assignment_community
    target = c.memberships[c.member]
    for role in (c.roles["Visible"], c.roles["Moderation"], c.roles["Voice"]):
        await command(assignment_client, c, c.owner, target, role)
    before = await assignment_state(c.server_id)
    body = await command(assignment_client, c, c.owner, target, c.default_role_id, "DELETE")
    after = await assignment_state(c.server_id)
    assert_transition(before, after, c, c.owner, target, c.default_role_id, False)
    assert after["default_role_id"] == c.default_role_id
    await access(
        assignment_client, assignment_internal_settings, c, c.member, "text", "send_messages", False
    )
    for kind, permission in [("text", "manage_messages"), ("voice", "connect_voice")]:
        await access(
            assignment_client,
            assignment_internal_settings,
            c,
            c.member,
            kind,
            permission,
            True,
            body["access_version"],
        )
    # A visibility-only role and an action-only role jointly grant access.
    await command(assignment_client, c, c.owner, target, c.roles["Visible"], "DELETE")
    for kind, permission in [("text", "manage_messages"), ("voice", "connect_voice")]:
        await access(
            assignment_client, assignment_internal_settings, c, c.member, kind, permission, False
        )


@pytest.mark.parametrize("role_name", ["Admin", "Text"])
async def test_empty_and_redundant_pairs_advance_once_and_checked_retries_preserve_audit(
    invitation_client, assignment_community, assignment_state, role_name
):
    c = assignment_community
    target, role = c.memberships[c.member], c.roles[role_name]
    before = await assignment_state(c.server_id)
    for method in ("PUT", "DELETE"):
        body = await command(invitation_client, c, c.owner, target, role, method)
        after = await assignment_state(c.server_id)
        assert_transition(before, after, c, c.owner, target, role, method == "PUT")
        retry = await command(invitation_client, c, c.administrator, target, role, method)
        assert retry == body
        assert await assignment_state(c.server_id) == after
        before = after


@pytest.mark.parametrize("actor_name", ["member", "named_admin", "channel_manager"])
@pytest.mark.parametrize("method", ["PUT", "DELETE"])
async def test_ordinary_named_admin_channel_manager_and_staff_cannot_mutate_or_noop(
    invitation_client, assignment_community, assignment_state, actor_name, method
):
    c = assignment_community
    before = await assignment_state(c.server_id)
    # Existing pair for PUT; absent pair for DELETE. Neither can skip authorization.
    role = c.default_role_id if method == "PUT" else c.roles["Moderation"]
    for target, selected in [(c.memberships[c.member], role), (uuid4(), uuid4())]:
        result = await invitation_client.request(
            method, path(c, target, selected), headers=identity(getattr(c, actor_name))
        )
        assert result.status_code == 403
        assert result.json() == {"detail": "Missing required permission"}
        assert result.headers["Cache-Control"] == "no-store"
        assert await assignment_state(c.server_id) == before


@pytest.mark.parametrize("method", ["PUT", "DELETE"])
async def test_limited_manager_ceiling_applies_even_to_checked_noops(
    invitation_client, assignment_community, assignment_state, method
):
    c = assignment_community
    target = c.memberships[c.named_admin]
    if method == "PUT":
        await command(invitation_client, c, c.owner, target, c.roles["Operations"])
    before = await assignment_state(c.server_id)
    result = await invitation_client.request(
        method, path(c, target, c.roles["Operations"]), headers=identity(c.manager)
    )
    assert result.status_code == 403 and result.json() == {"detail": "Missing required permission"}
    assert await assignment_state(c.server_id) == before


async def test_empty_role_passes_ceiling_and_self_admin_removal_is_allowed_then_denied(
    invitation_client, assignment_community, assignment_state
):
    c = assignment_community
    await command(invitation_client, c, c.manager, c.memberships[c.manager], c.roles["Admin"])
    target, role = c.memberships[c.administrator], c.roles["Operations"]
    before = await assignment_state(c.server_id)
    await command(invitation_client, c, c.administrator, target, role, "DELETE")
    after = await assignment_state(c.server_id)
    assert_transition(before, after, c, c.administrator, target, role, False)
    result = await invitation_client.delete(
        path(c, target, role), headers=identity(c.administrator)
    )
    assert result.status_code == 403 and result.json() == {"detail": "Missing required permission"}
    assert await assignment_state(c.server_id) == after


@pytest.mark.parametrize("method", ["PUT", "DELETE"])
@pytest.mark.parametrize("state", ["missing", "nonmember", "suspended"])
async def test_server_privacy_precedes_all_target_resolution(
    runtime_engine, invitation_client, assignment_community, assignment_state, method, state
):
    c = assignment_community
    if state == "suspended":
        async with create_session_factory(runtime_engine).begin() as session:
            await session.execute(
                update(Server)
                .where(Server.id == c.server_id)
                .values(suspended_at=datetime.now(UTC), suspended_by_user_id=uuid4())
            )
    before = await assignment_state(c.server_id)
    requested = path(c, uuid4(), uuid4())
    if state == "missing":
        requested = requested.replace(str(c.server_id), str(uuid4()))
    actor = c.outsider if state == "nonmember" else c.owner
    result = await invitation_client.request(method, requested, headers=identity(actor))
    assert result.status_code == 404 and result.json() == {"detail": "Server not found"}
    assert result.headers["Cache-Control"] == "no-store"
    assert await assignment_state(c.server_id) == before


@pytest.mark.parametrize("method", ["PUT", "DELETE"])
async def test_scoped_targets_use_member_then_role_denials_without_mutation(
    runtime_engine, invitation_client, assignment_community, assignment_state, method
):
    c = assignment_community
    async with create_session_factory(runtime_engine).begin() as session:
        other = await create_server_atomically(
            session, name="Foreign assignment", icon_url=None, user_id=c.owner, request_id=uuid4()
        )
        c.cleanup_server_ids.add(other.server.id)
    before = await assignment_state(c.server_id)
    foreign_before = await assignment_state(other.server.id)
    for target, role, detail in [
        (uuid4(), uuid4(), "Member not found"),
        (other.server.owner_membership_id, c.default_role_id, "Member not found"),
        (c.memberships[c.member], uuid4(), "Role not found"),
        (c.memberships[c.member], other.server.default_role_id, "Role not found"),
    ]:
        result = await invitation_client.request(
            method, path(c, target, role), headers=identity(c.owner)
        )
        assert result.status_code == 404 and result.json() == {"detail": detail}
        assert result.headers["Cache-Control"] == "no-store"
        assert await assignment_state(c.server_id) == before
        assert await assignment_state(other.server.id) == foreign_before


async def test_departed_incarnation_never_transfers_assignments_after_rejoin(
    runtime_engine, invitation_client, assignment_community, assignment_state
):
    c = assignment_community
    old_id = c.memberships[c.named_admin]
    async with create_session_factory(runtime_engine).begin() as session:
        await session.execute(delete(Membership).where(Membership.id == old_id))
        new = Membership(server_id=c.server_id, user_id=c.named_admin)
        session.add(new)
        await session.flush()
        new_id = new.id
    before = await assignment_state(c.server_id)
    assert not any(row.membership_id in {old_id, new_id} for row in before["assignments"])
    for method in ("PUT", "DELETE"):
        result = await invitation_client.request(
            method, path(c, old_id, c.default_role_id), headers=identity(c.owner)
        )
        assert result.status_code == 404 and result.json() == {"detail": "Member not found"}
        assert await assignment_state(c.server_id) == before
    await command(invitation_client, c, c.owner, new_id, c.default_role_id)
    after = await assignment_state(c.server_id)
    assert_transition(before, after, c, c.owner, new_id, c.default_role_id, True)
    assert not any(row.membership_id == old_id for row in after["assignments"])


@pytest.mark.parametrize("method", ["PUT", "DELETE"])
@pytest.mark.parametrize("stage", ["flush", "commit"])
async def test_actual_rollback_preserves_pair_counter_intent_and_unrelated_state(
    runtime_engine, assignment_community, assignment_state, method, stage
):
    c = assignment_community
    factory = create_session_factory(runtime_engine)
    target, role = c.memberships[c.named_admin], c.default_role_id
    if method == "DELETE":
        async with factory() as session:
            await roles.assign_role(session, c.owner, c.server_id, target, role)
    before = await assignment_state(c.server_id)
    failure = RuntimeError("test-only failure at session boundary")

    class FailingSession(AsyncSession):
        async def flush(self, objects=None):
            staged = any(
                isinstance(row, CommunityOutbox)
                and row.event_type == "servers.permissions_changed.v1"
                for row in self.new
            )
            await super().flush(objects)
            if stage == "flush" and staged:
                raise failure

        async def commit(self):
            await self.flush()
            if stage == "commit":
                raise failure
            await super().commit()

    async with FailingSession(runtime_engine, expire_on_commit=False) as session:
        operation = roles.assign_role if method == "PUT" else roles.remove_role
        with pytest.raises(RuntimeError) as error:
            await operation(session, c.owner, c.server_id, target, role)
        assert error.value is failure
        await session.rollback()
        assert not session.in_transaction()
    assert await assignment_state(c.server_id) == before


async def test_large_access_counter_survives_public_transport_exactly(
    runtime_engine, invitation_client, assignment_community, assignment_state
):
    c = assignment_community
    async with create_session_factory(runtime_engine).begin() as session:
        await session.execute(
            update(Server).where(Server.id == c.server_id).values(access_version=2**53)
        )
    body = await command(
        invitation_client, c, c.owner, c.memberships[c.named_admin], c.default_role_id
    )
    assert body["access_version"] == 2**53 + 1
    assert (await assignment_state(c.server_id))["intents"][-1].access_version == 2**53 + 1
