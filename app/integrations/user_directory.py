"""Consume Users' minimal internal contact contracts with bounded, secret-safe I/O.

The lifespan owns the shared HTTP client. Missing configuration or provider failure
never falls back to accepting a recipient or private contact; channels are independent.
"""

from uuid import UUID

import httpx
from pydantic import BaseModel, ConfigDict, ValidationError

from app.core.config import InternalServiceIngressSettings, ResilienceSettings, UsersSettings
from app.core.request_context import request_id_headers
from app.integrations.resilience import DependencyReads
from app.modules.messages.direct_service import DirectError


class _Existence(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    exists: bool


class _ContactDecision(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    allowed: bool


class HttpRecipientDirectory:
    """Ask Users without forwarding client identity, tokens, or message content.

    Existence and contact decisions are read-only in Users, so both run through
    the Users ``DependencyReads`` policy (bounded retries plus a circuit breaker)
    shared with the presence preference reader. An exhausted or rejected read is
    ``DirectError("unavailable")``; it never accepts a recipient or a contact.
    """

    def __init__(
        self,
        settings: UsersSettings,
        auth: InternalServiceIngressSettings,
        client: httpx.AsyncClient,
        reads: DependencyReads | None = None,
    ) -> None:
        self.settings = settings
        self.auth = auth
        self.client = client
        self.reads = reads or DependencyReads(
            "users", ResilienceSettings(), settings.timeout_seconds
        )

    async def exists(self, user_id: UUID) -> bool:
        """Fail closed on timeout, redirects, unsafe responses and missing credentials."""
        credential = self.auth.credential.get_secret_value()
        if not self.settings.base_url or not credential:
            raise DirectError("unavailable")
        try:
            response = await self.reads.run(
                lambda: self.client.post(
                    self.settings.base_url.rstrip("/") + "/internal/v1/account-existence",
                    headers={self.auth.auth_header: credential, **request_id_headers()},
                    json={"user_id": str(user_id)},
                    timeout=self.settings.timeout_seconds,
                    follow_redirects=False,
                )
            )
            if response.status_code != 200:
                raise DirectError("unavailable")
            return _Existence.model_validate_json(response.content).exists
        except (httpx.HTTPError, ValidationError, ValueError) as error:
            raise DirectError("unavailable") from error

    async def allows_contact(self, initiator_user_id: UUID, recipient_user_id: UUID) -> bool:
        """Fail closed unless Users confirms the current directed-contact decision."""
        credential = self.auth.credential.get_secret_value()
        if not self.settings.base_url or not credential:
            raise DirectError("unavailable")
        try:
            response = await self.reads.run(
                lambda: self.client.post(
                    self.settings.base_url.rstrip("/") + "/internal/v1/contact-decisions",
                    headers={self.auth.auth_header: credential, **request_id_headers()},
                    json={
                        "initiator_user_id": str(initiator_user_id),
                        "recipient_user_id": str(recipient_user_id),
                    },
                    timeout=self.settings.timeout_seconds,
                    follow_redirects=False,
                )
            )
            if response.status_code != 200:
                raise DirectError("unavailable")
            return _ContactDecision.model_validate_json(response.content).allowed
        except (httpx.HTTPError, ValidationError, ValueError) as error:
            raise DirectError("unavailable") from error
