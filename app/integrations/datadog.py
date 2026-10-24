"""Publish optional aggregate gauges without making Datadog a domain dependency.

Fixed UTC-day timestamps and stable tags make repeated exports replace snapshots
instead of adding events. Historical ingestion must be enabled for this namespace.
No user, community, host, session or message identifiers are exported. This worker
owns its HTTP client and cancellation; database work finishes before outbound I/O.
"""

import asyncio
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager, suppress
from datetime import UTC, date, datetime, time, timedelta
from typing import Literal

import httpx
from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

logger = logging.getLogger(__name__)
DailyCounts = Callable[[date, date], Awaitable[dict[date, int]]]


class DatadogSettings(BaseSettings):
    """Validate optional server-only intake configuration; blank keys disable export."""

    model_config = SettingsConfigDict(env_prefix="DATADOG_", extra="ignore")
    site: Literal[
        "datadoghq.com",
        "datadoghq.eu",
        "us3.datadoghq.com",
        "us5.datadoghq.com",
        "ap1.datadoghq.com",
        "ap2.datadoghq.com",
        "uk1.datadoghq.com",
    ] = "datadoghq.com"
    api_key: SecretStr = SecretStr("")
    local_emulator_enabled: bool = False

    def validate_environment(self, environment: str) -> None:
        """Confine the fixed HTTP emulator destination to explicit development.

        Reject the opt-in in every other environment, even without credentials.
        A generic intake URL override would let production bypass the provider
        allowlist; this switch only selects the maintained Compose service.
        """
        if self.local_emulator_enabled and environment.casefold() != "development":
            raise ValueError("The Datadog emulator is available only in development")


async def publish_daily_gauges(
    client: httpx.AsyncClient,
    settings: DatadogSettings,
    source: DailyCounts,
    metric: str,
    service: str,
    environment: str,
) -> None:
    """Reconcile 90 daily snapshots, including zeros only within known coverage.

    A source returns no points for untracked dates. The current day is provisional;
    later exports correct it and recently committed transactions. Historical gauges
    are replaced at the same timestamp, so replicas never double a total.
    """
    settings.validate_environment(environment)
    today = datetime.now(UTC).date()
    counts = await source(today - timedelta(days=89), today)
    if not counts:
        return
    series = [
        {
            "metric": metric,
            "type": 3,
            "tags": [f"service:{service}", f"env:{environment}"],
            "points": [
                {"timestamp": int(datetime.combine(day, time.min, UTC).timestamp()), "value": value}
                for day, value in sorted(counts.items())
            ],
        }
    ]
    response = await client.post(
        (
            "http://datadog-emulator:8080/api/v2/series"
            if settings.local_emulator_enabled
            else f"https://api.{settings.site}/api/v2/series"
        ),
        json={"series": series},
        headers={"DD-API-KEY": settings.api_key.get_secret_value()},
    )
    response.raise_for_status()


async def _export_loop(
    client: httpx.AsyncClient,
    settings: DatadogSettings,
    source: DailyCounts,
    metric: str,
    service: str,
    environment: str,
) -> None:
    """Keep optional telemetry failures at the worker boundary, with bounded work.

    The next reconciliation retries the same daily snapshots (300 seconds in
    Datadog, five seconds in the development emulator for local feedback). Log only
    the failure class, never exception strings that may contain URLs or credentials.
    Cancellation is not swallowed and no unbounded shutdown work is retained.
    """
    while True:
        try:
            async with asyncio.timeout(15):
                await publish_daily_gauges(client, settings, source, metric, service, environment)
        except Exception as error:
            logger.warning("Datadog export unavailable (%s)", type(error).__name__)
        await asyncio.sleep(5 if settings.local_emulator_enabled else 300)


@asynccontextmanager
async def datadog_exporter(
    settings: DatadogSettings,
    source: DailyCounts,
    metric: str,
    service: str,
    environment: str,
) -> AsyncIterator[None]:
    """Own an optional worker for exactly the application lifespan.

    Creating settings/importing this module opens no connection. Shutdown cancels
    pending reads/HTTP before closing the client; provider availability never gates
    HTTP acceptance or readiness. Blank credentials create neither task nor client.
    """
    settings.validate_environment(environment)
    if not settings.api_key.get_secret_value():
        yield
        return
    async with httpx.AsyncClient(timeout=3, follow_redirects=False, trust_env=False) as client:
        task = asyncio.create_task(
            _export_loop(client, settings, source, metric, service, environment),
            name="datadog-daily-metrics",
        )
        try:
            yield
        finally:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task
