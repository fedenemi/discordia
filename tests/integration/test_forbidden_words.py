"""Verify authorization and concurrent replacement against PostgreSQL."""

import asyncio
from uuid import uuid4

import pytest

pytestmark = pytest.mark.integration


def headers(user):
    return {"X-Discordia-User-Id": str(user), "X-Discordia-Is-Staff": "false"}


@pytest.mark.parametrize(
    "actor,expected",
    [
        ("owner", 200),
        ("administrator", 200),
        ("inviter", 403),
        ("unprivileged", 403),
        ("outsider", 404),
    ],
)
async def test_authorization(invitation_community, invitation_client, actor, expected):
    c = invitation_community
    user = uuid4() if actor == "outsider" else getattr(c, actor)
    path = f"/api/v1/servers/{c.server_id}/forbidden-words"
    response = await invitation_client.get(path, headers=headers(user))
    assert response.status_code == expected
    assert response.headers["cache-control"] == "no-store"
    response = await invitation_client.put(
        path, headers=headers(user), json={"words": ["sol"], "forbidden_words_version": "1"}
    )
    assert response.status_code == expected


async def test_replacement_conflict_and_persistence(invitation_community, invitation_client):
    c = invitation_community
    path = f"/api/v1/servers/{c.server_id}/forbidden-words"
    identity = headers(c.owner)

    async def replace(word):
        return await invitation_client.put(
            path, headers=identity, json={"words": [word], "forbidden_words_version": "1"}
        )

    results = await asyncio.gather(replace("SOL"), replace("luna"))
    assert sorted(result.status_code for result in results) == [200, 409]
    result = await invitation_client.get(path, headers=identity)
    assert result.json()["forbidden_words_version"] == "2"
    assert result.json()["words"] in [["sol"], ["luna"]]
    result = await invitation_client.put(
        path, headers=identity, json={"words": [], "forbidden_words_version": "2"}
    )
    assert result.json()["forbidden_words_version"] == "3"
    assert (await invitation_client.get(path, headers=identity)).json()["words"] == []


async def test_internal_read_requires_credential_and_observes_committed_updates(
    invitation_community, invitation_client
):
    c = invitation_community
    public = f"/api/v1/servers/{c.server_id}/forbidden-words"
    internal = f"/internal/v1/servers/{c.server_id}/forbidden-words"
    assert (await invitation_client.get(internal)).status_code == 401
    assert (
        await invitation_client.get(internal, headers={"X-Test-Selection-Service": "bad"})
    ).status_code == 401
    duplicate = await invitation_client.get(
        internal,
        headers=[
            ("X-Test-Selection-Service", "selection-access-test-only"),
            ("X-Test-Selection-Service", "selection-access-test-only"),
        ],
    )
    assert duplicate.status_code == 401
    auth = {"X-Test-Selection-Service": "selection-access-test-only"}
    empty = await invitation_client.get(internal, headers=auth)
    assert empty.status_code == 200
    assert empty.json()["words"] == []
    saved = await invitation_client.put(
        public, headers=headers(c.owner), json={"words": ["SOL"], "forbidden_words_version": "1"}
    )
    assert saved.status_code == 200
    observed = await invitation_client.get(internal, headers=auth)
    assert observed.json() == saved.json()
    assert observed.headers["cache-control"] == "no-store"
    assert (
        await invitation_client.get(f"/internal/v1/servers/{uuid4()}/forbidden-words", headers=auth)
    ).status_code == 404


async def test_downgrade_rejects_cleared_previously_edited_list(
    invitation_community, invitation_client, integration_database
):
    import subprocess
    import sys

    c = invitation_community
    path = f"/api/v1/servers/{c.server_id}/forbidden-words"
    for revision, words in [("1", ["sol"]), ("2", [])]:
        response = await invitation_client.put(
            path,
            headers=headers(c.owner),
            json={"words": words, "forbidden_words_version": revision},
        )
        assert response.status_code == 200
    result = subprocess.run(
        [sys.executable, "-m", "alembic", "downgrade", "0014_merge_channel_overrides"],
        env=integration_database.migration_environment(),
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert result.returncode != 0
    assert "Cannot downgrade after forbidden words have been edited" in result.stderr
    response = await invitation_client.get(path, headers=headers(c.owner))
    assert response.json()["forbidden_words_version"] == "3"
    assert response.json()["words"] == []


async def test_message_moderator_can_read_and_replace(
    invitation_community, invitation_client, runtime_engine
):
    from sqlalchemy.ext.asyncio import async_sessionmaker

    from app.modules.community.models import MembershipRole, Role, RolePermission

    c = invitation_community
    async with async_sessionmaker(runtime_engine).begin() as session:
        role = Role(server_id=c.server_id, name="Message moderator", hierarchy_position=2)
        session.add(role)
        await session.flush()
        session.add(RolePermission(role_id=role.id, permission="manage_messages"))
        session.add(
            MembershipRole(
                server_id=c.server_id, membership_id=c.memberships[c.unprivileged], role_id=role.id
            )
        )
    path = f"/api/v1/servers/{c.server_id}/forbidden-words"
    identity = headers(c.unprivileged)
    assert (await invitation_client.get(path, headers=identity)).status_code == 200
    navigation = await invitation_client.get(f"/api/v1/servers/{c.server_id}", headers=identity)
    assert navigation.json()["can_manage_forbidden_words"] is True
    assert navigation.json()["can_manage_messages"] is False
    response = await invitation_client.put(
        path, headers=identity, json={"words": ["sol"], "forbidden_words_version": "1"}
    )
    assert response.status_code == 200
    assert response.json()["words"] == ["sol"]
