"""PostgreSQL integration tests for channel repository queries and persistence."""

from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from sqlalchemy import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.modules.community.models import Category, Membership, Role, Server
from app.modules.community.repository import (
    create_category,
    create_channel,
    find_categories_by_server,
    find_category_by_id,
    find_category_by_name,
    find_channel_by_name,
    find_channels_by_server,
    update_channel,
)


async def _seed_test_server(
    connection: AsyncConnection,
) -> tuple[UUID, UUID, UUID]:
    """Create a server with owner membership and return (server_id, owner_id, category_id)."""
    server_id = uuid4()
    owner_user_id = uuid4()
    owner_membership_id = uuid4()
    default_role_id = uuid4()
    category_id = uuid4()

    await connection.execute(
        insert(Server).values(
            id=server_id,
            name="Channel Test Server",
            created_by_user_id=owner_user_id,
            creation_request_id=uuid4(),
            owner_membership_id=owner_membership_id,
            default_role_id=default_role_id,
        )
    )
    await connection.execute(
        insert(Membership).values(
            id=owner_membership_id,
            server_id=server_id,
            user_id=owner_user_id,
        )
    )
    await connection.execute(
        insert(Role).values(
            id=default_role_id,
            server_id=server_id,
            name="Member",
            hierarchy_position=0,
        )
    )
    await connection.execute(
        insert(Category).values(
            id=category_id,
            server_id=server_id,
            name="Text Channels",
            created_at=datetime(2020, 1, 1, tzinfo=UTC),
        )
    )
    return server_id, owner_user_id, category_id


@pytest.mark.integration
async def test_find_category_by_id(database_connection: AsyncConnection) -> None:
    server_id, _, category_id = await _seed_test_server(database_connection)
    other_server_id = uuid4()

    async with AsyncSession(bind=database_connection, expire_on_commit=False) as session:
        found = await find_category_by_id(session, server_id, category_id)
        assert found is not None
        assert found.id == category_id
        assert found.server_id == server_id

        # Non-existent category
        assert await find_category_by_id(session, server_id, uuid4()) is None

        # Category belonging to different server
        assert await find_category_by_id(session, other_server_id, category_id) is None


@pytest.mark.integration
async def test_create_and_find_categories_by_name_and_stable_order(
    database_connection: AsyncConnection,
) -> None:
    server_id, _, seeded_category_id = await _seed_test_server(database_connection)

    async with AsyncSession(bind=database_connection, expire_on_commit=False) as session:
        created = await create_category(
            session,
            server_id=server_id,
            name="Voice Rooms",
        )
        found = await find_category_by_name(session, server_id, "Voice Rooms")
        categories = await find_categories_by_server(session, server_id)

    assert found is not None
    assert found.id == created.id
    assert found.server_id == server_id
    assert [(category.created_at, category.id) for category in categories] == sorted(
        (category.created_at, category.id) for category in categories
    )
    assert [category.id for category in categories] == [seeded_category_id, created.id]


@pytest.mark.integration
async def test_find_channel_by_name_with_null_and_assigned_categories(
    database_connection: AsyncConnection,
) -> None:
    server_id, _, category_id = await _seed_test_server(database_connection)

    async with AsyncSession(bind=database_connection, expire_on_commit=False) as session:
        # Create channel without category
        root_ch = await create_channel(
            session,
            server_id=server_id,
            category_id=None,
            name="announcements",
            kind="text",
        )
        # Create channel with category
        cat_ch = await create_channel(
            session,
            server_id=server_id,
            category_id=category_id,
            name="announcements",
            kind="text",
        )
        await session.flush()

        # Lookup channel with category_id=None
        found_root = await find_channel_by_name(session, server_id, None, "announcements")
        assert found_root is not None
        assert found_root.id == root_ch.id
        assert found_root.category_id is None

        # Lookup channel with category_id=category_id
        found_cat = await find_channel_by_name(session, server_id, category_id, "announcements")
        assert found_cat is not None
        assert found_cat.id == cat_ch.id
        assert found_cat.category_id == category_id

        # Lookup non-existent name
        assert await find_channel_by_name(session, server_id, None, "random") is None


@pytest.mark.integration
async def test_create_channel_enforces_uniqueness_constraint(
    database_connection: AsyncConnection,
) -> None:
    server_id, _, category_id = await _seed_test_server(database_connection)

    async with AsyncSession(bind=database_connection, expire_on_commit=False) as session:
        await create_channel(
            session,
            server_id=server_id,
            category_id=category_id,
            name="lounge",
            kind="voice",
        )
        await session.flush()

        # Duplicate in the same category scope should raise IntegrityError
        with pytest.raises(IntegrityError):
            await create_channel(
                session,
                server_id=server_id,
                category_id=category_id,
                name="lounge",
                kind="voice",
            )
            await session.flush()


@pytest.mark.integration
async def test_created_topic_is_returned_by_the_navigation_read(
    database_connection: AsyncConnection,
) -> None:
    server_id, _, _ = await _seed_test_server(database_connection)

    async with AsyncSession(bind=database_connection, expire_on_commit=False) as session:
        created = await create_channel(
            session,
            server_id=server_id,
            category_id=None,
            name="news",
            kind="text",
            topic="Release announcements",
        )
        channels = await find_channels_by_server(session, server_id)

    navigation_channel = next(channel for channel in channels if channel.id == created.id)
    assert navigation_channel.topic == "Release announcements"
    assert navigation_channel.version == 1


@pytest.mark.integration
async def test_update_channel_rejects_a_stale_version(
    database_connection: AsyncConnection,
) -> None:
    server_id, _, _ = await _seed_test_server(database_connection)

    async with AsyncSession(bind=database_connection, expire_on_commit=False) as session:
        created = await create_channel(
            session,
            server_id=server_id,
            category_id=None,
            name="general",
            kind="text",
            topic="First topic",
        )
        updated = await update_channel(
            session,
            server_id=server_id,
            channel_id=created.id,
            expected_version=1,
            name=None,
            topic="Second topic",
        )
        stale = await update_channel(
            session,
            server_id=server_id,
            channel_id=created.id,
            expected_version=1,
            name="silently-lost",
            topic=None,
        )

    assert updated is not None
    assert updated.topic == "Second topic"
    assert updated.version == 2
    assert stale is None


@pytest.mark.integration
async def test_update_channel_moves_category_atomically_and_distinguishes_omission_from_null(
    database_connection: AsyncConnection,
) -> None:
    server_id, _, source_category_id = await _seed_test_server(database_connection)

    async with AsyncSession(bind=database_connection, expire_on_commit=False) as session:
        destination = await create_category(
            session,
            server_id=server_id,
            name="Voice Rooms",
        )
        channel = await create_channel(
            session,
            server_id=server_id,
            category_id=source_category_id,
            name="lounge",
            kind="voice",
        )
        moved = await update_channel(
            session,
            server_id=server_id,
            channel_id=channel.id,
            expected_version=1,
            name=None,
            topic=None,
            category_id=destination.id,
        )
        assert moved is not None
        assert moved.category_id == destination.id
        assert moved.version == 2

        metadata_only = await update_channel(
            session,
            server_id=server_id,
            channel_id=channel.id,
            expected_version=2,
            name=None,
            topic="Team voice",
        )
        assert metadata_only is not None
        assert metadata_only.category_id == destination.id
        assert metadata_only.topic == "Team voice"
        assert metadata_only.version == 3

        moved_to_general = await update_channel(
            session,
            server_id=server_id,
            channel_id=channel.id,
            expected_version=3,
            name=None,
            topic=None,
            category_id=None,
        )

    assert moved_to_general is not None
    assert moved_to_general.category_id is None
    assert moved_to_general.version == 4
