"""Regression coverage for the default server bootstrap rows."""

from typing import cast
from uuid import uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community.repository import create_server_atomically


class RecordingSession:
    """Record pending rows without requiring PostgreSQL for this invariant."""

    def __init__(self) -> None:
        self.rows: list[object] = []
        self.flushes: list[list[object] | None] = []

    def add(self, row: object) -> None:
        self.rows.append(row)

    async def flush(self, rows: list[object] | None = None) -> None:
        self.flushes.append(rows)


@pytest.mark.asyncio
async def test_default_channels_have_unique_names_within_the_server() -> None:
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
