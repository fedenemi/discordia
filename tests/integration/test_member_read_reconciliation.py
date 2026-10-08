"""Public real mutations reconcile against fresh privileged snapshots, including no-ops."""

import pytest
from sqlalchemy import select

from app.db.session import create_session_factory
from app.modules.community.models import MemberMute
from tests.integration.test_member_reads import complete, identity, read

pytestmark = pytest.mark.integration


async def test_real_mutation_refresh_preserves_overlap_noops_replacement_and_deletion(
    runtime_engine,
    invitation_client,
    assignment_community,
    assignment_state,
):
    c = assignment_community
    target = c.memberships[c.member]
    base = f"/api/v1/servers/{c.server_id}"

    async def refresh(expected_roles, expected_grants, expected_version):
        before = await assignment_state(c.server_id)
        async with create_session_factory(runtime_engine)() as observer:
            mutes_before = (
                await observer.execute(
                    select(MemberMute).where(
                        MemberMute.server_id == c.server_id,
                    )
                )
            ).all()
        pages = await complete(invitation_client, c, target, limit=1)
        actual = [role for page in pages for role in page["assigned_role_ids"]]
        assert actual == sorted(str(role) for role in expected_roles)
        assert all(p["access_version"] == str(expected_version) for p in pages)
        assert all(
            p["permission_presentation"]["explicit_grants"] == sorted(expected_grants)
            for p in pages
        )
        assert await assignment_state(c.server_id) == before
        async with create_session_factory(runtime_engine)() as observer:
            mutes_after = (
                await observer.execute(
                    select(MemberMute).where(
                        MemberMute.server_id == c.server_id,
                    )
                )
            ).all()
        # This fixture has no mute rows; role reads cannot invent moderation history.
        assert mutes_after == mutes_before == []
        return pages[-1]

    async def assign(role, method, changed):
        before = await assignment_state(c.server_id)
        result = await invitation_client.request(
            method,
            f"{base}/members/{target}/roles/{role}",
            headers=identity(c.owner),
        )
        assert result.status_code == 200
        version = result.json()["access_version"]
        assert type(version) is int and version == before["access_version"] + int(changed)
        if not changed:
            assert await assignment_state(c.server_id) == before
        return version

    baseline = {"connect_voice", "create_invites", "send_messages", "speak", "view_channels"}
    version = (await assignment_state(c.server_id))["access_version"]
    await refresh([c.default_role_id], baseline, version)
    text = c.roles["Text"]
    version = await assign(text, "PUT", True)
    await refresh([c.default_role_id, text], baseline, version)
    assert await assign(text, "PUT", False) == version
    await refresh([c.default_role_id, text], baseline, version)
    version = await assign(c.default_role_id, "DELETE", True)
    text_grants = {"create_invites", "send_messages", "view_channels"}
    page = await refresh([text], text_grants, version)
    assert page["permission_presentation"]["eligibility"]["send_messages"] is True
    assert await assign(c.default_role_id, "DELETE", False) == version
    await refresh([text], text_grants, version)

    current_role = next(r for r in (await assignment_state(c.server_id))["roles"] if r.id == text)
    result = await invitation_client.put(
        f"{base}/roles/{text}/permissions",
        headers=identity(c.owner),
        json={"permissions": ["manage_messages", "view_channels"], "version": current_role.version},
    )
    assert result.status_code == 200 and result.json()["version"] == current_role.version + 1
    version += 1
    await refresh([text], {"manage_messages", "view_channels"}, version)
    before = await assignment_state(c.server_id)
    result = await invitation_client.put(
        f"{base}/roles/{text}/permissions",
        headers=identity(c.owner),
        json={
            "permissions": ["view_channels", "manage_messages", "view_channels"],
            "version": current_role.version + 1,
        },
    )
    assert result.status_code == 200 and await assignment_state(c.server_id) == before
    await refresh([text], {"manage_messages", "view_channels"}, version)

    moderation = c.roles["Moderation"]
    version = await assign(moderation, "PUT", True)
    await refresh([text, moderation], {"manage_messages", "view_channels"}, version)
    result = await invitation_client.request(
        "DELETE",
        f"{base}/roles/{text}",
        headers=identity(c.owner),
        json={"version": current_role.version + 1},
    )
    assert result.status_code == 204
    version += 1
    page = await refresh([moderation], {"manage_messages"}, version)
    assert page["permission_presentation"]["eligibility"]["manage_messages"] is False
    version = await assign(c.roles["Visible"], "PUT", True)
    page = await refresh(
        [moderation, c.roles["Visible"]], {"manage_messages", "view_channels"}, version
    )
    assert page["permission_presentation"]["eligibility"]["manage_messages"] is True
    await read(invitation_client, c)
