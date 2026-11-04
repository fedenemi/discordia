"""Consume Users' minimal internal existence contract with bounded, secret-safe I/O.

The lifespan owns the shared HTTP client. Missing configuration or provider failure
never falls back to accepting an unknown recipient; channel messaging is independent.
"""

from uuid import UUID

import httpx
from pydantic import BaseModel, ConfigDict, ValidationError

from app.core.config import InternalServiceIngressSettings, UsersSettings
from app.modules.messages.direct_service import DirectError


class _Existence(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    exists: bool


class HttpRecipientDirectory:
    """Ask Users without forwarding client identity, credentials or message content."""

    def __init__(
        self,
        settings: UsersSettings,
        auth: InternalServiceIngressSettings,
        client: httpx.AsyncClient,
    ) -> None:
        self.settings = settings
        self.auth = auth
        self.client = client

    async def exists(self, user_id: UUID) -> bool:
        """Fail closed on timeout, redirects, unsafe responses and missing credentials."""
        credential = self.auth.credential.get_secret_value()
        if not self.settings.base_url or not credential:
            raise DirectError("unavailable")
        try:
            response = await self.client.post(
                self.settings.base_url.rstrip("/") + "/internal/v1/account-existence",
                headers={self.auth.auth_header: credential},
                json={"user_id": str(user_id)},
                timeout=self.settings.timeout_seconds,
                follow_redirects=False,
            )
            if response.status_code != 200:
                raise DirectError("unavailable")
            return _Existence.model_validate_json(response.content).exists
        except (httpx.HTTPError, ValidationError, ValueError) as error:
            raise DirectError("unavailable") from error
