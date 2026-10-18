"""PostgreSQL and HTTP coverage for persisted manual navigation ordering."""

import asyncio

import pytest


async def _create_category(client, server_id, user_id, name: str) -> dict[str, object]:
    response = await client.post(
        f"/api/v1/servers/{server_id}/categories",
        headers={"X-Discordia-User-Id": str(user_id)},
        json={"name": name},
    )
    assert response.status_code == 201
    return response.json()


async def _navigation(client, server_id, user_id) -> dict[str, object]:
    response = await client.get(
        f"/api/v1/servers/{server_id}",
        headers={"X-Discordia-User-Id": str(user_id)},
    )
    assert response.status_code == 200
    return response.json()


@pytest.mark.integration
async def test_order_persists_for_every_member_and_general_remains_synthetic(
    invitation_community,
    invitation_client,
) -> None:
    community = invitation_community
    server_id = community.server_id
    owner_headers = {"X-Discordia-User-Id": str(community.owner)}
    first = await _create_category(invitation_client, server_id, community.owner, "Project Rooms")
    second = await _create_category(invitation_client, server_id, community.owner, "Voice Rooms")
    channel_response = await invitation_client.post(
        f"/api/v1/servers/{server_id}/channels",
        headers=owner_headers,
        json={"name": "announcements", "kind": "text"},
    )
    assert channel_response.status_code == 201
    channel = channel_response.json()

    before = await _navigation(invitation_client, server_id, community.owner)
    reorder_category = await invitation_client.patch(
        f"/api/v1/servers/{server_id}/navigation-order",
        headers=owner_headers,
        json={
            "resource_type": "category",
            "resource_id": second["id"],
            "position": 0,
            "order_version": before["order_version"],
        },
    )
    assert reorder_category.status_code == 200
    move_channel = await invitation_client.patch(
        f"/api/v1/servers/{server_id}/navigation-order",
        headers=owner_headers,
        json={
            "resource_type": "channel",
            "resource_id": channel["id"],
            "category_id": second["id"],
            "position": 0,
            "order_version": reorder_category.json()["order_version"],
        },
    )
    assert move_channel.status_code == 200

    owner_navigation = await _navigation(invitation_client, server_id, community.owner)
    member_navigation = await _navigation(invitation_client, server_id, community.inviter)
    assert owner_navigation["order_version"] == move_channel.json()["order_version"]
    assert member_navigation["categories"] == owner_navigation["categories"]
    assert member_navigation["channels"] == owner_navigation["channels"]
    assert [item["id"] for item in owner_navigation["categories"]] == [
        second["id"],
        first["id"],
    ]
    moved = next(item for item in owner_navigation["channels"] if item["id"] == channel["id"])
    assert moved["category_id"] == second["id"]
    assert moved["position"] == 0
    general = [item for item in owner_navigation["channels"] if item["category_id"] is None]
    assert [item["position"] for item in general] == list(range(len(general)))

    denied = await invitation_client.patch(
        f"/api/v1/servers/{server_id}/navigation-order",
        headers={"X-Discordia-User-Id": str(community.unprivileged)},
        json={
            "resource_type": "category",
            "resource_id": first["id"],
            "position": 0,
            "order_version": owner_navigation["order_version"],
        },
    )
    assert denied.status_code == 403


@pytest.mark.integration
async def test_same_revision_reorder_race_has_one_winner(
    invitation_community,
    invitation_client,
) -> None:
    community = invitation_community
    server_id = community.server_id
    categories = [
        await _create_category(invitation_client, server_id, community.owner, name)
        for name in ("First", "Second", "Third")
    ]
    navigation = await _navigation(invitation_client, server_id, community.owner)
    headers = {"X-Discordia-User-Id": str(community.owner)}
    path = f"/api/v1/servers/{server_id}/navigation-order"

    responses = await asyncio.gather(
        invitation_client.patch(
            path,
            headers=headers,
            json={
                "resource_type": "category",
                "resource_id": categories[1]["id"],
                "position": 0,
                "order_version": navigation["order_version"],
            },
        ),
        invitation_client.patch(
            path,
            headers=headers,
            json={
                "resource_type": "category",
                "resource_id": categories[2]["id"],
                "position": 0,
                "order_version": navigation["order_version"],
            },
        ),
    )

    assert sorted(response.status_code for response in responses) == [200, 409]
    reloaded = await _navigation(invitation_client, server_id, community.owner)
    assert [item["position"] for item in reloaded["categories"]] == [0, 1, 2]
    assert int(reloaded["order_version"]) == int(navigation["order_version"]) + 1
