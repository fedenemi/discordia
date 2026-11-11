"""Verify moderation-report persistence, concurrency, and HTTP policy in PostgreSQL."""

import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, select

from app.core.config import GatewayIngressSettings
from app.core.factory import create_app
from app.db.session import create_session_factory
from app.modules.community.models import Membership, ModerationReport, Server
from app.modules.community.reports import (
    MessageReportTarget,
    MessageReportTargetProviderError,
)
from app.modules.community.server_deletion_repository import SqlAlchemyServerDeletionRepository

pytestmark = pytest.mark.integration


class ControlledMessageTargets:
    """Stand in for the separately delivered Communications internal contract."""

    def __init__(self) -> None:
        self.author_user_id: UUID | None = None
        self.created_at = datetime(2026, 11, 7, 12, tzinfo=UTC)
        self.available = True

    async def read(self, server_id, channel_id, message_id):
        if not self.available:
            raise MessageReportTargetProviderError
        assert self.author_user_id is not None
        return MessageReportTarget(
            type="message",
            channel_id=channel_id,
            message_id=message_id,
            author_user_id=self.author_user_id,
            message_created_at=self.created_at,
        )


@pytest_asyncio.fixture
async def report_client(runtime_engine, integration_database):
    settings = integration_database.runtime.model_copy(
        update={
            "gateway": GatewayIngressSettings(service_credential="report-gateway-test"),
        }
    )
    app = create_app(settings=settings)
    app.state.settings = settings
    app.state.session_factory = create_session_factory(runtime_engine)
    targets = ControlledMessageTargets()
    app.state.message_report_target_reader = targets
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        headers={"X-Discordia-Gateway-Authorization": "report-gateway-test"},
    ) as client:
        yield SimpleNamespace(client=client, targets=targets)


def identity(user_id: UUID) -> dict[str, str]:
    return {"X-Discordia-User-Id": str(user_id)}


def path(server_id: UUID) -> str:
    return f"/api/v1/servers/{server_id}/moderation/reports"


def user_body(user_id: UUID, *, request_id=None, reason="Observed behavior") -> dict:
    return {
        "request_id": str(request_id or uuid4()),
        "target": {"type": "user", "user_id": str(user_id)},
        "reason": reason,
    }


async def text_channel_id(engine, server_id: UUID) -> UUID:
    from app.modules.community.models import Channel

    async with create_session_factory(engine)() as session:
        channel_id = await session.scalar(
            select(Channel.id).where(Channel.server_id == server_id, Channel.kind == "text")
        )
    assert channel_id is not None
    return channel_id


async def test_user_report_retry_duplicate_review_and_replacement(
    report_client, invitation_community
) -> None:
    client = report_client.client
    community = invitation_community
    endpoint = path(community.server_id)
    body = user_body(community.peer)

    created = await client.post(endpoint, headers=identity(community.owner), json=body)
    replay = await client.post(endpoint, headers=identity(community.owner), json=body)
    duplicate = await client.post(
        endpoint,
        headers=identity(community.owner),
        json=user_body(community.peer),
    )
    denied = await client.get(endpoint, headers=identity(community.unprivileged))

    assert [created.status_code, replay.status_code, duplicate.status_code] == [201, 200, 409]
    assert replay.json() == created.json()
    assert duplicate.json() == {"detail": "report_already_pending"}
    assert denied.status_code == 403

    catalog = await client.get(endpoint, headers=identity(community.owner))
    assert catalog.status_code == 200
    assert [item["id"] for item in catalog.json()["reports"]] == [created.json()["id"]]
    resolved = await client.patch(
        f"{endpoint}/{created.json()['id']}",
        headers=identity(community.owner),
        json={"status": "reviewed"},
    )
    replacement = await client.post(
        endpoint,
        headers=identity(community.owner),
        json=user_body(community.peer),
    )
    assert resolved.status_code == 200 and resolved.json()["status"] == "reviewed"
    assert replacement.status_code == 201 and replacement.json()["id"] != created.json()["id"]


async def test_message_report_keeps_only_confirmed_metadata(
    report_client, invitation_community, runtime_engine
) -> None:
    community = invitation_community
    report_client.targets.author_user_id = community.peer
    channel_id = await text_channel_id(runtime_engine, community.server_id)
    message_id = uuid4()
    body = {
        "request_id": str(uuid4()),
        "target": {
            "type": "message",
            "channel_id": str(channel_id),
            "message_id": str(message_id),
        },
        "reason": "Reported without copying message content",
    }

    response = await report_client.client.post(
        path(community.server_id),
        headers=identity(community.owner),
        json=body,
    )

    assert response.status_code == 201
    assert response.json()["target"]["author_user_id"] == str(community.peer)
    async with create_session_factory(runtime_engine)() as session:
        stored = await session.get(ModerationReport, UUID(response.json()["id"]))
        assert stored is not None
        assert stored.message_id == message_id
        assert stored.target_user_id == community.peer
        assert not hasattr(stored, "content")


async def test_message_provider_failure_rolls_back_without_report(
    report_client, invitation_community, runtime_engine
) -> None:
    community = invitation_community
    report_client.targets.author_user_id = community.peer
    report_client.targets.available = False
    channel_id = await text_channel_id(runtime_engine, community.server_id)
    response = await report_client.client.post(
        path(community.server_id),
        headers=identity(community.owner),
        json={
            "request_id": str(uuid4()),
            "target": {
                "type": "message",
                "channel_id": str(channel_id),
                "message_id": str(uuid4()),
            },
            "reason": "Provider unavailable",
        },
    )
    assert response.status_code == 503
    async with create_session_factory(runtime_engine)() as session:
        count = len(
            (
                await session.scalars(
                    select(ModerationReport).where(
                        ModerationReport.server_id == community.server_id
                    )
                )
            ).all()
        )
    assert count == 0


async def test_concurrent_pending_commands_commit_once(
    report_client, invitation_community, runtime_engine
) -> None:
    community = invitation_community
    endpoint = path(community.server_id)
    first, second = await asyncio.gather(
        report_client.client.post(
            endpoint,
            headers=identity(community.owner),
            json=user_body(community.peer),
        ),
        report_client.client.post(
            endpoint,
            headers=identity(community.owner),
            json=user_body(community.peer),
        ),
    )
    assert sorted((first.status_code, second.status_code)) == [201, 409]
    async with create_session_factory(runtime_engine)() as session:
        rows = (
            await session.scalars(
                select(ModerationReport).where(
                    ModerationReport.server_id == community.server_id,
                    ModerationReport.status == "pending",
                )
            )
        ).all()
    assert len(rows) == 1


async def test_report_survives_target_departure_and_terminal_deletion_purges_it(
    report_client, invitation_community, runtime_engine
) -> None:
    community = invitation_community
    created = await report_client.client.post(
        path(community.server_id),
        headers=identity(community.owner),
        json=user_body(community.peer),
    )
    assert created.status_code == 201
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        await session.execute(
            delete(Membership).where(
                Membership.server_id == community.server_id,
                Membership.user_id == community.peer,
            )
        )
    visible = await report_client.client.get(
        path(community.server_id), headers=identity(community.owner)
    )
    assert visible.status_code == 200
    assert visible.json()["reports"][0]["target"]["user_id"] == str(community.peer)

    async with factory() as session:
        deletion = SqlAlchemyServerDeletionRepository(session)
        server = await deletion.lock_active_server(community.server_id)
        assert isinstance(server, Server)
        await deletion.start_deletion(server, community.owner, datetime.now(UTC))
        await deletion.commit()
    async with factory() as session:
        assert (
            await session.scalar(
                select(ModerationReport.id).where(ModerationReport.server_id == community.server_id)
            )
            is None
        )
