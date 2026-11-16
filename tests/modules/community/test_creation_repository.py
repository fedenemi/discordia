"""Regression coverage for the default server bootstrap rows."""

from typing import cast
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community.models import CommunityOutbox
from app.modules.community.repository import create_server_atomically


class RecordingSession:
    """Record pending rows without requiring PostgreSQL for this invariant."""

    def __init__(self) -> None:
        self.rows: list[object] = []
        self.flushes: list[list[object] | None] = []

    def add(self, row: object) -> None:
        self.rows.append(row)

    async def execute(self, statement):
        return None

    async def flush(self, rows: list[object] | None = None) -> None:
        self.flushes.append(rows)


@pytest.mark.asyncio
async def test_default_channels_have_unique_names_within_the_server(monkeypatch) -> None:
    monkeypatch.setattr("app.modules.community.repository.stage_membership_count", AsyncMock())
    recording_session = RecordingSession()

    result = await create_server_atomically(
        cast(AsyncSession, recording_session),
        name="My Server",
        icon_url=None,
        user_id=uuid4(),
        request_id=uuid4(),
    )

    assert recording_session.flushes == [
        [result.server],
        [result.membership, result.role],
        None,
    ]
    assert [(channel.name, channel.kind) for channel in result.channels] == [
        ("general", "text"),
        ("general-voice", "voice"),
    ]
    assert len({channel.name for channel in result.channels}) == 2
    outbox = [row for row in recording_session.rows if isinstance(row, CommunityOutbox)]
    membership_events = [row for row in outbox if row.event_type == "servers.membership_changed.v1"]
    live = [row.payload for row in outbox if row.event_type == "servers.live_dispatch.v1"]
    assert live == [
        {
            "audience": {"kind": "users", "user_ids": [str(result.membership.user_id)]},
            "event": "server.joined",
            "data": {"server_id": str(result.server.id)},
        }
    ]
    assert len(membership_events) == 1
    event = membership_events[0]
    assert event.server_id == result.server.id
    assert event.event_type == "servers.membership_changed.v1"
    assert event.access_version == 1
    assert event.payload == {
        "server_id": str(result.server.id),
        "user_id": str(result.membership.user_id),
        "membership_id": str(result.membership.id),
        "present": True,
        "access_version": 1,
        "actor_id": str(result.membership.user_id),
        "changed_at": result.membership.joined_at.isoformat(),
    }
