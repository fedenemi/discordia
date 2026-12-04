"""PostgreSQL proof that the navigation send hint equals the enforced send decision.

Every case reads the public navigation response and then asks the internal
``send_messages`` decision Communications uses for each channel that response
lists. The two answers must match channel by channel, whatever grants, channel
rules or mute state the case commits first.
"""

from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import event, select, update

from app.db.session import create_session_factory
from app.modules.community.models import (
    ChannelRoleOverride,
    MemberMute,
    MembershipRole,
    Role,
    RolePermission,
    Server,
)
from app.modules.community.repository import create_channel

pytestmark = pytest.mark.integration
INTERNAL = {"X-Test-Selection-Service": "selection-access-test-only"}


async def _decision_allows(client, community, user_id: UUID, channel_id: str) -> bool:
    response = await client.post(
        "/internal/v1/channel-access-decisions",
        headers=INTERNAL,
        json={
            "user_id": str(user_id),
            "server_id": str(community.server_id),
            "channel_id": channel_id,
            "permission": "send_messages",
        },
    )
    assert response.status_code in (200, 404)
    return response.status_code == 200


async def _navigation(client, community, user_id: UUID) -> dict:
    """Read navigation and require each send hint to equal the internal decision."""
    response = await client.get(
        f"/api/v1/servers/{community.server_id}",
        headers={"X-Discordia-User-Id": str(user_id)},
    )
    assert response.status_code == 200
    body = response.json()
    for channel in body["channels"]:
        assert channel["can_send_messages"] is await _decision_allows(
            client, community, user_id, channel["id"]
        ), channel
    return body


def _hints(body: dict) -> dict[str, bool]:
    return {channel["kind"]: channel["can_send_messages"] for channel in body["channels"]}


async def _add_role(factory, community, user_id: UUID, permissions: list[str]) -> UUID:
    async with factory.begin() as session:
        role = Role(server_id=community.server_id, name="Scenario", hierarchy_position=5)
        session.add(role)
        await session.flush()
        session.add_all(RolePermission(role_id=role.id, permission=p) for p in permissions)
        session.add(
            MembershipRole(
                server_id=community.server_id,
                membership_id=community.memberships[user_id],
                role_id=role.id,
            )
        )
        return role.id


async def _mute(factory, community, membership_id: UUID, **values) -> datetime:
    """Commit one mute row; the default is active for one more hour."""
    now = datetime.now(UTC)
    fields = {"created_at": now - timedelta(hours=2), "expires_at": now + timedelta(hours=1)}
    fields.update(values)
    async with factory.begin() as session:
        session.add(
            MemberMute(
                server_id=community.server_id,
                membership_id=membership_id,
                created_by_user_id=community.owner,
                request_id=uuid4(),
                **fields,
            )
        )
    return fields["expires_at"]


async def _owner_membership(factory, community) -> UUID:
    async with factory() as session:
        return await session.scalar(
            select(Server.owner_membership_id).where(Server.id == community.server_id)
        )


async def test_default_member_may_write_in_text_channels_only(
    invitation_community, invitation_client
) -> None:
    body = await _navigation(invitation_client, invitation_community, invitation_community.inviter)

    assert _hints(body) == {"text": True, "voice": False}
    assert body["mute_expires_at"] is None


@pytest.mark.parametrize("actor", ["owner", "administrator"])
async def test_owner_and_administrator_bypass_grants(
    invitation_community, invitation_client, actor: str
) -> None:
    body = await _navigation(
        invitation_client, invitation_community, getattr(invitation_community, actor)
    )

    assert _hints(body) == {"text": True, "voice": False}


async def test_read_only_member_still_lists_the_channel_without_a_send_hint(
    runtime_engine, invitation_community, invitation_client
) -> None:
    community = invitation_community
    factory = create_session_factory(runtime_engine)
    await _add_role(factory, community, community.unprivileged, ["view_channels"])

    body = await _navigation(invitation_client, community, community.unprivileged)

    assert _hints(body) == {"text": False, "voice": False}
    assert body["mute_expires_at"] is None


@pytest.mark.parametrize("effect", ["deny", "allow"])
async def test_channel_rule_changes_the_hint_for_that_channel_only(
    runtime_engine, invitation_community, invitation_client, effect: str
) -> None:
    community = invitation_community
    factory = create_session_factory(runtime_engine)
    # A deny narrows the default role's server-wide grant; an allow widens a
    # role that only grants visibility.
    if effect == "deny":
        actor, role_id = community.inviter, community.default_role_id
    else:
        actor = community.unprivileged
        role_id = await _add_role(factory, community, actor, ["view_channels"])
    async with factory.begin() as session:
        ruled = await create_channel(
            session, server_id=community.server_id, category_id=None, name="ruled", kind="text"
        )
        session.add(
            ChannelRoleOverride(
                server_id=community.server_id,
                channel_id=ruled.id,
                role_id=role_id,
                permission="send_messages",
                effect=effect,
            )
        )

    body = await _navigation(invitation_client, community, actor)

    by_id = {channel["id"]: channel for channel in body["channels"]}
    assert by_id[str(ruled.id)]["can_send_messages"] is (effect == "allow")
    others = [c["can_send_messages"] for c in body["channels"] if c["kind"] == "text"]
    assert sorted(others) == [False, True]


@pytest.mark.parametrize("actor", ["inviter", "owner", "administrator"])
async def test_active_mute_denies_every_channel_and_reports_its_deadline(
    runtime_engine, invitation_community, invitation_client, actor: str
) -> None:
    community = invitation_community
    user_id = getattr(community, actor)
    factory = create_session_factory(runtime_engine)
    # The fixture lists only non-owner memberships; a mute overrides ownership too.
    membership_id = community.memberships.get(user_id) or await _owner_membership(
        factory, community
    )
    deadline = await _mute(factory, community, membership_id)

    body = await _navigation(invitation_client, community, user_id)

    # The member keeps reading: channels are still listed, only writing is denied.
    assert _hints(body) == {"text": False, "voice": False}
    assert datetime.fromisoformat(body["mute_expires_at"]) == deadline
    assert body["mute_expires_at"].endswith("Z")


@pytest.mark.parametrize("ended", ["expired", "revoked"])
async def test_ended_mute_restores_the_hint_without_a_deadline(
    runtime_engine, invitation_community, invitation_client, ended: str
) -> None:
    community = invitation_community
    factory = create_session_factory(runtime_engine)
    membership_id = community.memberships[community.inviter]
    now = datetime.now(UTC)
    if ended == "expired":
        await _mute(factory, community, membership_id, expires_at=now - timedelta(hours=1))
    else:
        await _mute(
            factory,
            community,
            membership_id,
            revoked_at=now - timedelta(minutes=1),
            revoked_by_user_id=community.owner,
        )

    body = await _navigation(invitation_client, community, community.inviter)

    assert _hints(body) == {"text": True, "voice": False}
    assert body["mute_expires_at"] is None


async def test_mute_of_another_member_does_not_leak_into_this_response(
    runtime_engine, invitation_community, invitation_client
) -> None:
    community = invitation_community
    factory = create_session_factory(runtime_engine)
    await _mute(factory, community, community.memberships[community.peer])

    body = await _navigation(invitation_client, community, community.inviter)

    assert _hints(body) == {"text": True, "voice": False}
    assert body["mute_expires_at"] is None


async def test_suspended_server_exposes_no_hint(
    runtime_engine, invitation_community, invitation_client
) -> None:
    community = invitation_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        await session.execute(
            update(Server)
            .where(Server.id == community.server_id)
            .values(suspended_at=datetime.now(UTC), suspended_by_user_id=community.owner)
        )

    response = await invitation_client.get(
        f"/api/v1/servers/{community.server_id}",
        headers={"X-Discordia-User-Id": str(community.inviter)},
    )

    assert response.status_code == 404


async def test_send_hints_cost_the_same_statements_for_any_channel_count(
    runtime_engine, invitation_community, invitation_client
) -> None:
    community = invitation_community
    factory = create_session_factory(runtime_engine)
    path = f"/api/v1/servers/{community.server_id}"
    headers = {"X-Discordia-User-Id": str(community.inviter)}
    statements: list[str] = []

    def record(connection, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    async def count() -> tuple[int, int]:
        statements.clear()
        response = await invitation_client.get(path, headers=headers)
        assert response.status_code == 200
        return len(statements), len(response.json()["channels"])

    event.listen(runtime_engine.sync_engine, "before_cursor_execute", record)
    try:
        few_statements, few_channels = await count()
        async with factory.begin() as session:
            for index in range(8):
                await create_channel(
                    session,
                    server_id=community.server_id,
                    category_id=None,
                    name=f"extra-{index}",
                    kind="text",
                )
        many_statements, many_channels = await count()
    finally:
        event.remove(runtime_engine.sync_engine, "before_cursor_execute", record)

    assert many_channels == few_channels + 8
    assert many_statements == few_statements
