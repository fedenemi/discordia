"""Community module dependencies for FastAPI injection."""

import hmac
from uuid import UUID

from fastapi import Header, HTTPException, Request, status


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


def require_internal_service_credential(request: Request) -> None:
    """Reject internal calls unless exactly one configured secret matches.

    This check stays at the Servers transport boundary because the caller is a
    service, not an end-user session. Reading all raw header values prevents a
    proxy or framework from turning duplicate credentials into an ambiguous
    authorization decision. Constant-time comparison limits the useful timing
    signal when an approved service presents a wrong credential, and the
    credential is never included in an exception or log message.
    """

    application_settings = getattr(request.app.state, "settings", None)
    internal_settings = getattr(application_settings, "internal", None)
    if internal_settings is None:
        raise _unauthorized_internal_request()

    values = request.headers.getlist(internal_settings.service_auth_header)
    if len(values) != 1:
        raise _unauthorized_internal_request()

    supplied_credential = values[0].encode("utf-8")
    configured_credential = internal_settings.service_credential.get_secret_value().encode("utf-8")
    if not hmac.compare_digest(supplied_credential, configured_credential):
        raise _unauthorized_internal_request()


def _unauthorized_internal_request() -> HTTPException:
    """Return the stable response used for every internal-authentication failure."""

    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Unauthorized",
        headers={"Cache-Control": "no-store"},
    )
