"""Source identity fixtures shared by HTTP, BSON and publication contract tests."""

from uuid import UUID, uuid4


def recipient(user_id: UUID | None = None, membership_id: UUID | None = None) -> dict[str, UUID]:
    return {"user_id": user_id or uuid4(), "membership_id": membership_id or uuid4()}
