"""Read Users-owned private activity preferences through its internal batch contract."""

from typing import Literal
from uuid import UUID

import httpx
from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    TypeAdapter,
    ValidationError,
    field_validator,
)

from app.core.config import InternalServiceIngressSettings, ResilienceSettings, UsersSettings
from app.core.request_context import request_id_headers
from app.integrations.resilience import DependencyReads
from app.integrations.schemas import _parse_canonical_uuid


class PreferencesUnavailable(Exception):
    """Prevent callers from treating an unavailable private preference as automatic."""


class _Preference(BaseModel):
    model_config = ConfigDict(extra="forbid")
    user_id: UUID
    activity_preference: Literal["automatic", "invisible", "do_not_disturb"]
    activity_preference_version: str = Field(pattern=r"^[1-9][0-9]{0,18}$")
    _canonical_user_id = field_validator("user_id", mode="before")(_parse_canonical_uuid)

    @field_validator("activity_preference_version")
    @classmethod
    def bounded_version(cls, value: str) -> str:
        if not value.isascii() or not value.isdecimal() or int(value) > 9223372036854775807:
            raise ValueError("Invalid activity preference version")
        return value


class PreferenceChangedEvent(BaseModel):
    """Validate the committed Users hint without trusting its preference as a snapshot."""

    model_config = ConfigDict(extra="forbid")
    id: UUID
    type: Literal["users.activity_preference_changed.v1"]
    occurred_at: AwareDatetime
    payload: _Preference
    _canonical_id = field_validator("id", mode="before")(_parse_canonical_uuid)


class HttpActivityPreferences:
    """Read fresh batches without exposing the credential or trusting malformed responses.

    The batch read changes nothing in Users, so it runs through the Users
    ``DependencyReads`` policy (bounded retries plus a circuit breaker). An
    exhausted or rejected read is still ``PreferencesUnavailable``.
    """

    def __init__(
        self,
        settings: UsersSettings,
        auth: InternalServiceIngressSettings,
        client: httpx.AsyncClient,
        reads: DependencyReads | None = None,
    ):
        self.settings, self.auth, self.client = settings, auth, client
        self.reads = reads or DependencyReads(
            "users", ResilienceSettings(), settings.timeout_seconds
        )

    async def get(self, user_ids: list[UUID]) -> dict[UUID, str]:
        """Return existing profiles only; all transport and contract failures fail closed."""
        credential = self.auth.credential.get_secret_value()
        if not self.settings.base_url or not credential or not 1 <= len(user_ids) <= 50:
            raise PreferencesUnavailable
        try:
            response = await self.reads.run(
                lambda: self.client.post(
                    self.settings.base_url.rstrip("/") + "/internal/v1/activity-preferences",
                    headers={self.auth.auth_header: credential, **request_id_headers()},
                    json={"user_ids": [str(user_id) for user_id in user_ids]},
                    timeout=self.settings.timeout_seconds,
                    follow_redirects=False,
                )
            )
            if response.status_code != 200:
                raise PreferencesUnavailable
            rows = TypeAdapter(list[_Preference]).validate_json(response.content)
            requested = set(user_ids)
            if len(rows) > len(requested) or any(row.user_id not in requested for row in rows):
                raise PreferencesUnavailable
            result = {row.user_id: row.activity_preference for row in rows}
            if len(result) != len(rows):
                raise PreferencesUnavailable
            return result
        except (httpx.HTTPError, ValidationError, ValueError) as error:
            raise PreferencesUnavailable from error
