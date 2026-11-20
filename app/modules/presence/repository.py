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

    async def activity_until_change(
        self, user_ids: list[UUID], idle_seconds: int
    ) -> tuple[dict[UUID, bool], float | None]:
        """Return :meth:`activity` plus the seconds until time alone can change it.

        Presence changes without any write in two cases: a lease runs out (the client
        stopped renewing, for example because its process died) and a live connection
        crosses the idle boundary. Both instants are known from the stored rows, so the
        caller can read again exactly then instead of re-reading on an interval. The
        earliest lease expiry among live connections is used, not the latest: a
        connection that ends early can take the user's only recent interaction with it.
        ``None`` means nothing here will change until someone writes, which always
        comes with an invalidation. All arithmetic uses the MongoDB clock.
        """
        idle_ms = idle_seconds * 1000
        pipeline = [
            {"$match": {"user_id": {"$in": user_ids}, "$expr": {"$gt": ["$expires_at", "$$NOW"]}}},
            {
                "$group": {
                    "_id": "$user_id",
                    "lease_ms": {"$min": {"$subtract": ["$expires_at", "$$NOW"]}},
                    "recent_ms": {
                        "$max": {
                            "$subtract": [{"$add": ["$last_interaction_at", idle_ms]}, "$$NOW"]
                        }
                    },
                }
            },
        ]
        cursor = await self.collection.aggregate(pipeline)
        live: dict[UUID, bool] = {}
        deadlines: list[float] = []
        async for row in cursor:
            recent_ms = row.get("recent_ms")
            recent = recent_ms is not None and recent_ms > 0
            live[row["_id"]] = recent
            deadlines.append(row["lease_ms"])
            if recent:
                deadlines.append(recent_ms)
        return live, (max(min(deadlines), 0) / 1000 if deadlines else None)
