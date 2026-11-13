"""Verify custom emoji catalog authority, validation, capacity and deletion on PostgreSQL.

A private loopback image origin records every upload so rejected requests can be
shown to persist neither a row nor a stored object.
"""

from io import BytesIO
from types import SimpleNamespace
from uuid import uuid4

import pytest
import pytest_asyncio
from PIL import Image
from sqlalchemy import func, select

from app.db.session import create_session_factory
from app.integrations.object_storage import LocalCdnServerIconStorage
from app.modules.community.custom_emojis import CUSTOM_EMOJI_CAPACITY
from app.modules.community.models import CustomEmoji, MembershipRole, Role, RolePermission
from tests.server_icon_fixtures import image_bytes, isolated_icon_origin

pytestmark = pytest.mark.integration

INTERNAL = {"X-Test-Selection-Service": "selection-access-test-only"}


def identity(user):
    return {"X-Discordia-User-Id": str(user), "X-Discordia-Is-Staff": "false"}


def gif_bytes() -> bytes:
    frames = [Image.new("P", (2, 2), color) for color in (1, 2)]
    with BytesIO() as buffer:
        frames[0].save(buffer, format="GIF", save_all=True, append_images=frames[1:])
        return buffer.getvalue()


@pytest_asyncio.fixture
async def emojis(invitation_client, invitation_community, runtime_engine):
    """Grant manage_emojis to the inviter's default role and attach a private origin."""
    factory = create_session_factory(runtime_engine)
    c = invitation_community
    async with factory.begin() as session:
        role = Role(server_id=c.server_id, name="Emoji keeper", hierarchy_position=2)
        session.add(role)
        await session.flush()
        session.add(RolePermission(role_id=role.id, permission="manage_emojis"))
        session.add(
            MembershipRole(
                server_id=c.server_id, membership_id=c.memberships[c.peer], role_id=role.id
            )
        )
    with isolated_icon_origin() as origin:
        app = invitation_client._transport.app
        app.state.server_icon_storage = LocalCdnServerIconStorage(
            origin.base_url + "/upload", origin.base_url + "/server-icons", origin.credential
        )
        yield SimpleNamespace(
            client=invitation_client, community=c, origin=origin, factory=factory, app=app
        )


def path(c, suffix=""):
    return f"/api/v1/servers/{c.server_id}/emojis{suffix}"


async def upload(e, actor, name="party_cat", content=None, mime="image/png"):
    return await e.client.post(
        path(e.community),
        headers=identity(actor),
        data={"name": name},
        files={"image": ("emoji", content if content is not None else image_bytes(), mime)},
    )


async def stored_count(e) -> int:
    async with e.factory() as session:
        return await session.scalar(
            select(func.count())
            .select_from(CustomEmoji)
            .where(CustomEmoji.server_id == e.community.server_id)
        )


@pytest.mark.parametrize("actor", ["owner", "administrator", "peer"])
async def test_permitted_members_upload_and_every_member_reads(emojis, actor):
    c = emojis.community
    created = await upload(emojis, getattr(c, actor), content=gif_bytes(), mime="image/gif")
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["name"] == "party_cat"
    assert body["image_url"].endswith(".gif")
    catalog = await emojis.client.get(path(c), headers=identity(c.unprivileged))
    assert catalog.status_code == 200
    assert catalog.headers["cache-control"] == "no-store"
    assert catalog.json()["capacity"] == CUSTOM_EMOJI_CAPACITY
    assert catalog.json()["can_manage"] is False
    assert [item["id"] for item in catalog.json()["emojis"]] == [body["id"]]
    owner_view = await emojis.client.get(path(c), headers=identity(c.owner))
    assert owner_view.json()["can_manage"] is True


async def test_members_without_permission_cannot_upload_or_delete(emojis):
    c = emojis.community
    for actor in (c.inviter, c.unprivileged):
        assert (await upload(emojis, actor)).status_code == 403
    assert (await upload(emojis, uuid4())).status_code == 404
    assert emojis.origin.requests == []
    created = (await upload(emojis, c.owner)).json()
    denied = await emojis.client.delete(path(c, f"/{created['id']}"), headers=identity(c.inviter))
    assert denied.status_code == 403
    assert await stored_count(emojis) == 1


@pytest.mark.parametrize(
    ("name", "content", "mime", "detail"),
    [
        ("bad name", None, "image/png", "Invalid custom emoji name"),
        ("x", None, "image/png", "Invalid custom emoji name"),
        ("jpeg_cat", image_bytes("JPEG"), "image/jpeg", "Unsupported custom emoji image format"),
        ("big_cat", b"\x89PNG" + b"0" * (5 * 1024 * 1024), "image/png", None),
        ("fake_cat", image_bytes("PNG"), "image/gif", "Invalid custom emoji image"),
        ("broken_cat", image_bytes("PNG")[:20], "image/png", "Invalid custom emoji image"),
    ],
)
async def test_invalid_uploads_are_rejected_without_storage(emojis, name, content, mime, detail):
    response = await upload(emojis, emojis.community.owner, name=name, content=content, mime=mime)
    assert response.status_code == 422
    assert response.json()["detail"] == (detail or "Custom emoji image is too large")
    assert emojis.origin.requests == []
    assert await stored_count(emojis) == 0


async def test_duplicate_name_and_capacity_reject_before_upload(emojis):
    c = emojis.community
    assert (await upload(emojis, c.owner)).status_code == 201
    duplicate = await upload(emojis, c.owner)
    assert duplicate.status_code == 409
    assert duplicate.json()["detail"] == "Custom emoji name already exists"
    async with emojis.factory.begin() as session:
        session.add_all(
            CustomEmoji(
                server_id=c.server_id,
                name=f"filler_{index}",
                image_url="https://images.example.test/filler.png",
                created_by=c.owner,
            )
            for index in range(CUSTOM_EMOJI_CAPACITY - 1)
        )
    uploads = len(emojis.origin.requests)
    full = await upload(emojis, c.owner, name="one_more")
    assert full.status_code == 409
    assert full.json()["detail"] == "Custom emoji capacity reached"
    assert len(emojis.origin.requests) == uploads
    assert await stored_count(emojis) == CUSTOM_EMOJI_CAPACITY


async def test_missing_storage_and_provider_failure_are_safe(emojis):
    c = emojis.community
    emojis.origin.status = 500
    assert (await upload(emojis, c.owner)).status_code == 502
    emojis.app.state.server_icon_storage = None
    assert (await upload(emojis, c.owner)).status_code == 503
    assert await stored_count(emojis) == 0


async def test_deletion_removes_availability_and_frees_the_name(emojis):
    c = emojis.community
    created = (await upload(emojis, c.peer)).json()
    decision = {"server_id": str(c.server_id), "emoji_id": created["id"]}
    available = await emojis.client.post(
        "/internal/v1/custom-emoji-decisions", headers=INTERNAL, json=decision
    )
    assert available.status_code == 200
    assert available.json() == {"allowed": True, "emoji_id": created["id"], "name": "party_cat"}
    foreign = {**decision, "server_id": str(uuid4())}
    response = await emojis.client.post(
        "/internal/v1/custom-emoji-decisions", headers=INTERNAL, json=foreign
    )
    assert response.status_code == 404
    deleted = await emojis.client.delete(path(c, f"/{created['id']}"), headers=identity(c.peer))
    assert deleted.status_code == 204
    again = await emojis.client.delete(path(c, f"/{created['id']}"), headers=identity(c.peer))
    assert again.status_code == 404
    gone = await emojis.client.post(
        "/internal/v1/custom-emoji-decisions", headers=INTERNAL, json=decision
    )
    assert gone.status_code == 404
    assert gone.json() == {"allowed": False}
    assert (await upload(emojis, c.peer)).status_code == 201


async def test_internal_decision_requires_service_credential(emojis):
    body = {"server_id": str(emojis.community.server_id), "emoji_id": str(uuid4())}
    response = await emojis.client.post("/internal/v1/custom-emoji-decisions", json=body)
    assert response.status_code == 401
