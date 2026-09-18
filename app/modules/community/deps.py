"""Community module dependencies for FastAPI injection."""

from uuid import UUID

from fastapi import Header, HTTPException, status


async def get_current_user_id(
    x_discordia_user_id: str = Header(
        ...,
        alias="X-Discordia-User-Id",
        description="Authenticated user UUID set by the API gateway (DIS-98 contract).",
    ),
) -> UUID:
    """Extract and validate the trusted user identity from the gateway header.

    The API gateway is responsible for authenticating the user and setting the
    reserved ``X-Discordia-User-Id`` header. Backend services trust this value
    without re-validating the JWT.
    """
    try:
        return UUID(x_discordia_user_id)
    except (ValueError, AttributeError):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid user identity",
        ) from None
