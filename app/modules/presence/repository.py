"""Store expiring socket leases and aggregate live activity using MongoDB time.

Each document belongs to one accepted socket, not a user session. MongoDB evaluates
both renewal and expiry so instance clock skew and the delayed TTL worker cannot
make a stale connection appear live. The coordinator serializes renewal and removal
for each local socket; this adapter does not provide that process-local fence.
"""

from uuid import UUID


class PresenceRepository:
    """Own the shared presence connection collection; the caller owns the database."""

    def __init__(self, database):
        self.collection = database["presence_connections"]

    async def renew(
        self,
        connection_id: UUID,
        user_id: UUID,
        session_id: UUID,
        process_id: UUID,
        *,
        active: bool,
    ) -> None:
        """Atomically refresh a lease and record interaction only when explicitly reported."""
        await self.collection.update_one(
            {"_id": connection_id},
            [
                {
                    "$set": {
                        "user_id": {"$literal": user_id},
                        "session_id": {"$literal": session_id},
                        "process_id": {"$literal": process_id},
                        "expires_at": {"$add": ["$$NOW", 30000]},
                        "last_interaction_at": "$$NOW"
                        if active
                        else {"$ifNull": ["$last_interaction_at", None]},
                    }
                }
            ],
            upsert=True,
        )

    async def remove(self, connection_id: UUID) -> None:
        """Remove only the closing socket; other sessions continue to contribute."""
        await self.collection.delete_one({"_id": connection_id})

    async def activity(self, user_ids: list[UUID], idle_seconds: int) -> dict[UUID, bool]:
        """Return live users and whether any live connection has recent interaction.

        The bounded input is supplied by a subscription. Expiration and the exact
        idle boundary use the same MongoDB clock for every row in this aggregation.
        Missing users have no live connection. TTL is cleanup only.
        """
        pipeline = [
            {"$match": {"user_id": {"$in": user_ids}, "$expr": {"$gt": ["$expires_at", "$$NOW"]}}},
            {
                "$group": {
                    "_id": "$user_id",
                    "recent": {
                        "$max": {
                            "$cond": [
                                {
                                    "$gt": [
                                        "$last_interaction_at",
                                        {"$subtract": ["$$NOW", idle_seconds * 1000]},
                                    ]
                                },
                                1,
                                0,
                            ]
                        }
                    },
                }
            },
        ]
        cursor = await self.collection.aggregate(pipeline)
        return {row["_id"]: bool(row["recent"]) async for row in cursor}
