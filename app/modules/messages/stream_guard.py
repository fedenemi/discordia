"""Serialize message mutations against channel deletion without moving creation time.

A real temporary write is required: a same-value update may not acquire the
conflict that prevents a mutation from committing after the deletion fence.
Callers restore the timestamp in their transaction; rollback restores it on failure.
"""

from datetime import UTC, datetime, timedelta
from uuid import UUID

from pymongo.asynchronous.client_session import AsyncClientSession
from pymongo.asynchronous.database import AsyncDatabase

from app.modules.messages.exceptions import ChannelStreamFencedError


async def guard_channel_stream(
    database: AsyncDatabase, session: AsyncClientSession, channel_id: UUID
) -> tuple[datetime | None, UUID]:
    """Acquire the stream's real write conflict against the deletion fence.

    A same-value update could be optimized away, so advance the existing
    timestamp by at least one stored millisecond. The caller restores the
    timestamp before committing; a failed edit or delete rolls back this write.
    """
    stream = await database.channel_streams.find_one(
        {"_id": channel_id, "deleted_at": None}, session=session
    )
    if stream is None:
        raise ChannelStreamFencedError(f"Channel stream {channel_id} is deleted or fenced")
    last_message_at = stream.get("last_message_at")
    activity_at = datetime.now(UTC)
    if last_message_at is not None:
        activity_at = max(activity_at, last_message_at + timedelta(milliseconds=1))
    guard = await database.channel_streams.update_one(
        {"_id": channel_id, "deleted_at": None},
        {"$set": {"last_message_at": activity_at}},
        session=session,
    )
    if guard.modified_count != 1:
        raise ChannelStreamFencedError(f"Channel stream {channel_id} is deleted or fenced")
    return last_message_at, stream["server_id"]
