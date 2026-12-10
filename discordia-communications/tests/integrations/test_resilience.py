"""Verify the retry, time-budget and circuit-breaker policy without real time or network."""

import asyncio
import logging
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI
from pydantic import ValidationError

from app.core import factory
from app.core.config import (
    InternalServiceIngressSettings,
    ResilienceSettings,
    ServersSettings,
    Settings,
    UsersSettings,
)
from app.core.request_context import bound_request_id
from app.integrations.activity_preferences import HttpActivityPreferences
from app.integrations.channel_access import (
    ChannelAccessUnavailable,
    DefaultChannelAccessVerifier,
    HttpServersChannelAccessVerifier,
    set_channel_access_verifier,
)
from app.integrations.channel_mentions import HttpChannelMentionDecisionsProvider
from app.integrations.forbidden_words import HttpForbiddenWordsProvider
from app.integrations.live_audience import HttpLiveAudience
from app.integrations.resilience import (
    CircuitOpenError,
    DependencyReads,
    RetryBudgetExceeded,
)
from app.integrations.user_directory import HttpRecipientDirectory
from app.modules.messages.mentions import MentionTarget

USER, SERVER, CHANNEL = uuid4(), uuid4(), uuid4()


class FakeTime:
    """A clock that only moves when the policy sleeps or a test advances it."""

    def __init__(self) -> None:
        self.now = 1_000.0
        self.sleeps: list[float] = []

    def clock(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds


class Dependency:
    """A fake transport that answers from a script and records every request.

    A script entry is an HTTP status or an ``httpx`` exception class. When the
    script is exhausted the dependency answers 200 with ``body``.
    """

    def __init__(self, *script, body=None, time: FakeTime | None = None, latency: float = 0.0):
        self.script = list(script)
        self.body = body if body is not None else {"ok": True}
        self.requests: list[httpx.Request] = []
        self._time, self._latency = time, latency

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self._time is not None:
            self._time.now += self._latency
        outcome = self.script.pop(0) if self.script else 200
        if isinstance(outcome, int):
            return httpx.Response(outcome, json=self.body if outcome == 200 else {})
        raise outcome("provider detail", request=request)

    def client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.MockTransport(self.handler))


def reads_for(time: FakeTime, name: str = "servers", jitter: float = 1.0, **overrides):
    """Build a policy on the fake clock; jitter 1.0 selects each delay's ceiling."""
    return DependencyReads(
        name,
        ResilienceSettings(**overrides),
        clock=time.clock,
        sleep=time.sleep,
        jitter=lambda: jitter,
    )


async def read(reads: DependencyReads, client: httpx.AsyncClient) -> httpx.Response:
    return await reads.run(lambda: client.get("http://servers.test/internal/v1/decision"))


async def test_transient_failures_are_retried_with_growing_delays():
    time = FakeTime()
    dependency = Dependency(503, httpx.ConnectError)
    async with dependency.client() as client:
        response = await read(reads_for(time), client)

    assert response.status_code == 200
    assert len(dependency.requests) == 3
    assert time.sleeps == pytest.approx([0.1, 0.2])


async def test_delays_keep_half_the_ceiling_under_full_jitter_and_respect_the_cap():
    time = FakeTime()
    async with Dependency(503, 503).client() as client:
        await read(reads_for(time, jitter=0.0), client)
    assert time.sleeps == pytest.approx([0.05, 0.1])

    capped = FakeTime()
    async with Dependency(503, 503, 503, 503).client() as client:
        await read(
            reads_for(capped, retry_max_attempts=5, retry_max_delay_seconds=0.15, jitter=1.0),
            client,
        )
    assert capped.sleeps == pytest.approx([0.1, 0.15, 0.15, 0.15])


async def test_retries_stop_at_the_attempt_limit_and_surface_the_last_response():
    time = FakeTime()
    dependency = Dependency(503, 502, 504, 503)
    async with dependency.client() as client:
        response = await read(reads_for(time), client)

    assert response.status_code == 504
    assert len(dependency.requests) == 3
    assert len(time.sleeps) == 2


async def test_retries_stop_at_the_attempt_limit_and_raise_the_last_transport_error():
    time = FakeTime()
    dependency = Dependency(httpx.ConnectError, httpx.ReadTimeout, httpx.RemoteProtocolError)
    async with dependency.client() as client:
        with pytest.raises(httpx.RemoteProtocolError):
            await read(reads_for(time), client)

    assert len(dependency.requests) == 3


@pytest.mark.parametrize("status", [400, 401, 403, 404, 409, 422, 429, 500])
async def test_definitive_answers_are_returned_without_a_retry(status):
    time = FakeTime()
    dependency = Dependency(status)
    async with dependency.client() as client:
        response = await read(reads_for(time), client)

    assert response.status_code == status
    assert len(dependency.requests) == 1
    assert time.sleeps == []


async def test_configuration_errors_are_not_treated_as_transient():
    time = FakeTime()
    dependency = Dependency(httpx.UnsupportedProtocol)
    reads = reads_for(time)
    async with dependency.client() as client:
        with pytest.raises(httpx.UnsupportedProtocol):
            await read(reads, client)

    assert len(dependency.requests) == 1
    assert reads.breaker.state == "closed"


async def test_one_attempt_disables_retries():
    time = FakeTime()
    dependency = Dependency(503)
    async with dependency.client() as client:
        response = await read(reads_for(time, retry_max_attempts=1), client)

    assert response.status_code == 503
    assert len(dependency.requests) == 1


async def test_retries_stop_when_the_next_wait_would_pass_the_budget():
    time = FakeTime()
    dependency = Dependency(httpx.ReadTimeout, httpx.ReadTimeout, time=time, latency=1.95)
    async with dependency.client() as client:
        with pytest.raises(httpx.ReadTimeout):
            await read(reads_for(time, retry_budget_seconds=4.0), client)

    # 1.95 s + 0.1 s wait + 1.95 s leaves no room for the 0.2 s wait before a third attempt.
    assert len(dependency.requests) == 2
    assert time.sleeps == pytest.approx([0.1])


async def test_a_hung_attempt_is_cut_at_the_budget_deadline():
    reads = DependencyReads("servers", ResilienceSettings(retry_budget_seconds=0.05))

    with pytest.raises(RetryBudgetExceeded):
        await reads.run(lambda: asyncio.sleep(30))


async def test_an_outer_caller_timeout_cancels_the_read_instead_of_retrying():
    calls = 0

    async def hang():
        nonlocal calls
        calls += 1
        await asyncio.sleep(30)

    reads = DependencyReads("servers", ResilienceSettings())
    with pytest.raises(TimeoutError) as raised:
        async with asyncio.timeout(0.05):
            await reads.run(hang)

    assert not isinstance(raised.value, httpx.HTTPError)
    assert calls == 1
    assert reads.breaker.state == "closed"


async def test_breaker_opens_fails_fast_probes_and_closes(caplog):
    time = FakeTime()
    dependency = Dependency(503, httpx.ConnectTimeout, 504)
    reads = reads_for(
        time, retry_max_attempts=1, breaker_failure_threshold=3, breaker_open_seconds=10
    )
    caplog.set_level(logging.WARNING, logger="app.integrations.resilience")
    async with dependency.client() as client:
        assert (await read(reads, client)).status_code == 503
        with pytest.raises(httpx.ConnectTimeout):
            await read(reads, client)
        assert reads.breaker.state == "closed"
        assert (await read(reads, client)).status_code == 504
        assert reads.breaker.state == "open"

        with pytest.raises(CircuitOpenError):
            await read(reads, client)
        time.now += 9.9
        with pytest.raises(CircuitOpenError):
            await read(reads, client)
        assert len(dependency.requests) == 3

        time.now += 0.2
        assert (await read(reads, client)).status_code == 200
        assert reads.breaker.state == "closed"
        assert len(dependency.requests) == 4

    changes = [record for record in caplog.records if "Circuit breaker" in record.message]
    assert [record.levelno for record in changes] == [logging.WARNING] * 3
    assert ["opened" in changes[0].message, "half-open" in changes[1].message] == [True, True]
    assert "closed" in changes[2].message
    assert all("servers" in record.message for record in changes)


async def test_failed_probe_reopens_the_circuit_for_a_full_interval():
    time = FakeTime()
    dependency = Dependency(503, 503, 503)
    reads = reads_for(time, breaker_failure_threshold=2, breaker_open_seconds=10)
    async with dependency.client() as client:
        assert (await read(reads, client)).status_code == 503
        assert reads.breaker.state == "open"
        time.now += 10

        assert (await read(reads, client)).status_code == 503
        assert reads.breaker.state == "open"
        assert len(dependency.requests) == 3
        time.now += 9.9
        with pytest.raises(CircuitOpenError):
            await read(reads, client)

        time.now += 0.2
        assert (await read(reads, client)).status_code == 200
        assert reads.breaker.state == "closed"


async def test_breaker_opening_during_a_call_ends_its_retries():
    time = FakeTime()
    dependency = Dependency(503, 503, 503)
    reads = reads_for(time, breaker_failure_threshold=2)
    async with dependency.client() as client:
        response = await read(reads, client)

    assert response.status_code == 503
    assert len(dependency.requests) == 2
    assert len(time.sleeps) == 1


async def test_an_answer_resets_the_consecutive_failure_count():
    time = FakeTime()
    dependency = Dependency(503, 503, 404, 503, 503, 500, 503, 503)
    reads = reads_for(time, retry_max_attempts=1, breaker_failure_threshold=3)
    async with dependency.client() as client:
        for _ in range(8):
            await read(reads, client)

    assert reads.breaker.state == "closed"
    assert len(dependency.requests) == 8


async def test_half_open_admits_one_probe_and_a_cancelled_probe_frees_the_slot():
    time = FakeTime()
    reads = reads_for(time, retry_max_attempts=1, breaker_failure_threshold=1)
    started, release = asyncio.Event(), asyncio.Event()

    async def fail():
        raise httpx.ConnectError("provider detail")

    async def slow_probe():
        started.set()
        await release.wait()
        return httpx.Response(200)

    with pytest.raises(httpx.ConnectError):
        await reads.run(fail)
    time.now += 10

    probe = asyncio.create_task(reads.run(slow_probe))
    await started.wait()
    assert reads.breaker.state == "half_open"
    with pytest.raises(CircuitOpenError):
        await reads.run(slow_probe)

    probe.cancel()
    with pytest.raises(asyncio.CancelledError):
        await probe
    assert reads.breaker.state == "half_open"

    release.set()
    assert (await reads.run(slow_probe)).status_code == 200
    assert reads.breaker.state == "closed"


def test_policy_failures_are_httpx_errors_the_adapters_already_translate():
    assert issubclass(CircuitOpenError, httpx.TransportError)
    assert issubclass(RetryBudgetExceeded, httpx.TimeoutException)


def _servers() -> ServersSettings:
    return ServersSettings(base_url="http://servers.test", service_credential="test-only")


def _users():
    return UsersSettings(base_url="http://users.test"), InternalServiceIngressSettings(
        credential="test-only"
    )


# Each case: dependency name, a successful body, the expected result, and the read.
ADAPTER_READS = {
    "channel access (boolean contract)": (
        "servers",
        {"allowed": True},
        True,
        lambda client, reads: HttpServersChannelAccessVerifier(
            _servers(), client, reads
        ).can_view_channel(USER, CHANNEL),
    ),
    "channel access (typed unavailable contract)": (
        "servers",
        {"allowed": True, "server_id": str(SERVER)},
        200,
        lambda client, reads: HttpServersChannelAccessVerifier(
            _servers(), client, reads
        ).server_metrics_access(USER, SERVER),
    ),
    "live audience": (
        "servers",
        {"servers": []},
        [],
        lambda client, reads: HttpLiveAudience(_servers(), client, reads).scopes(USER),
    ),
    "forbidden words": (
        "servers",
        {"server_id": str(SERVER), "words": [], "forbidden_words_version": "1"},
        [],
        lambda client, reads: HttpForbiddenWordsProvider(_servers(), client, reads).get_words(
            SERVER
        ),
    ),
    "channel mentions": (
        "servers",
        {
            "targets": [{"kind": "everyone", "target_id": None, "decision": "plain_text"}],
            "recipients": [],
        },
        None,
        lambda client, reads: HttpChannelMentionDecisionsProvider(
            _servers(), client, reads
        ).get_mention_decisions(USER, SERVER, CHANNEL, [MentionTarget(kind="everyone")]),
    ),
    "activity preferences": (
        "users",
        [],
        {},
        lambda client, reads: HttpActivityPreferences(*_users(), client, reads).get([USER]),
    ),
    "account existence": (
        "users",
        {"exists": True},
        True,
        lambda client, reads: HttpRecipientDirectory(*_users(), client, reads).exists(USER),
    ),
    "contact decision": (
        "users",
        {"allowed": True},
        True,
        lambda client, reads: HttpRecipientDirectory(*_users(), client, reads).allows_contact(
            USER, uuid4()
        ),
    ),
}


async def _outcome(read_call) -> tuple[str, object]:
    """Reduce an adapter read to a comparable value or the type and text of its error."""
    try:
        return "value", await read_call
    except Exception as error:
        return "error", (type(error), str(error))


@pytest.mark.parametrize("case", ADAPTER_READS)
async def test_every_inter_service_read_retries_a_transient_failure(case):
    name, body, expected, call = ADAPTER_READS[case]
    time = FakeTime()
    dependency = Dependency(503, httpx.ConnectError, body=body)
    async with dependency.client() as client:
        kind, value = await _outcome(call(client, reads_for(time, name)))

    assert kind == "value"
    if expected is not None:
        assert value == expected
    assert len(dependency.requests) == 3
    assert time.sleeps == pytest.approx([0.1, 0.2])


@pytest.mark.parametrize("case", ADAPTER_READS)
async def test_every_attempt_of_a_read_forwards_the_request_id(case):
    name, body, _expected, call = ADAPTER_READS[case]
    dependency = Dependency(503, body=body)
    async with dependency.client() as client:
        with bound_request_id("kong-request-0001"):
            await _outcome(call(client, reads_for(FakeTime(), name)))
        await _outcome(call(client, reads_for(FakeTime(), name)))

    forwarded = [request.headers.get("X-Request-ID") for request in dependency.requests]
    assert forwarded == ["kong-request-0001", "kong-request-0001", None]


@pytest.mark.parametrize("case", ADAPTER_READS)
async def test_open_circuit_and_exhausted_retries_keep_the_fail_closed_outcome(case):
    name, body, _, call = ADAPTER_READS[case]

    # Reference: one failed call with no retry, which is the pre-policy behavior.
    single = Dependency(httpx.ConnectError, body=body)
    async with single.client() as client:
        unavailable = await _outcome(
            call(client, reads_for(FakeTime(), name, retry_max_attempts=1))
        )
    assert unavailable == ("value", False) or unavailable[0] == "error"

    time = FakeTime()
    exhausted = Dependency(httpx.ConnectError, httpx.ConnectError, httpx.ConnectError, body=body)
    async with exhausted.client() as client:
        assert await _outcome(call(client, reads_for(time, name))) == unavailable
    assert len(exhausted.requests) == 3

    rejected = Dependency(body=body)
    reads = reads_for(FakeTime(), name, breaker_failure_threshold=1)
    reads.breaker.record_failure()
    async with rejected.client() as client:
        assert await _outcome(call(client, reads)) == unavailable
    assert rejected.requests == []


async def test_boolean_channel_access_denies_while_the_circuit_is_open():
    """An open circuit can only deny: the allowing dependency is never consulted."""
    dependency = Dependency(body={"allowed": True})
    reads = reads_for(FakeTime(), breaker_failure_threshold=1)
    reads.breaker.record_failure()
    async with dependency.client() as client:
        verifier = HttpServersChannelAccessVerifier(_servers(), client, reads)
        assert await verifier.can_view_channel(USER, CHANNEL) is False
        assert await verifier.can_send_message(USER, CHANNEL, SERVER) is False
        assert await verifier.resolve_view_admission(USER, CHANNEL) is None
        # Voice reports the outage instead of a denial, so live rooms are not evicted.
        with pytest.raises(ChannelAccessUnavailable):
            await verifier.resolve_voice_admission(USER, CHANNEL, SERVER)
    assert dependency.requests == []


async def test_composition_root_shares_one_policy_per_dependency(settings):
    application = FastAPI()
    configured = settings.model_copy(update={"servers": _servers()})
    try:
        factory._configure_channel_access(application, configured)
        verifier = application.state.channel_access_verifier
        assert verifier._reads is application.state.servers_reads
        assert application.state.live_audience._reads is application.state.servers_reads
        assert application.state.activity_preferences.reads is application.state.users_reads
        assert application.state.servers_reads.name == "servers"
        assert application.state.users_reads.name == "users"
        assert application.state.users_reads.breaker is not application.state.servers_reads.breaker
    finally:
        set_channel_access_verifier(DefaultChannelAccessVerifier())
        await application.state.http_client.aclose()


def test_resilience_settings_defaults_and_environment(settings, monkeypatch):
    defaults = ResilienceSettings()
    assert defaults.retry_max_attempts == 3
    assert defaults.retry_base_delay_seconds == 0.1
    assert defaults.retry_max_delay_seconds == 1.0
    assert defaults.retry_budget_seconds == 4.0
    assert defaults.breaker_failure_threshold == 5
    assert defaults.breaker_open_seconds == 10.0

    values = {
        "RESILIENCE_RETRY_MAX_ATTEMPTS": "2",
        "RESILIENCE_RETRY_BASE_DELAY_SECONDS": "0.2",
        "RESILIENCE_RETRY_MAX_DELAY_SECONDS": "0.8",
        "RESILIENCE_RETRY_BUDGET_SECONDS": "3",
        "RESILIENCE_BREAKER_FAILURE_THRESHOLD": "7",
        "RESILIENCE_BREAKER_OPEN_SECONDS": "20",
    }
    for name, value in values.items():
        monkeypatch.setenv(name, value)
    configured = Settings(_env_file=None, mongodb=settings.mongodb).resilience
    assert configured == ResilienceSettings(
        retry_max_attempts=2,
        retry_base_delay_seconds=0.2,
        retry_max_delay_seconds=0.8,
        retry_budget_seconds=3,
        breaker_failure_threshold=7,
        breaker_open_seconds=20,
    )


@pytest.mark.parametrize(
    "invalid",
    [
        {"retry_max_attempts": 0},
        {"retry_max_attempts": 6},
        {"retry_base_delay_seconds": 0},
        {"retry_budget_seconds": 0},
        {"breaker_failure_threshold": 0},
        {"breaker_open_seconds": 0},
        {"retry_base_delay_seconds": 0.5, "retry_max_delay_seconds": 0.2},
    ],
)
def test_resilience_settings_reject_unusable_values(invalid):
    with pytest.raises(ValidationError):
        ResilienceSettings(**invalid)


async def test_budget_never_undercuts_the_dependency_timeout():
    """A ten-second attempt keeps its ten seconds under the four-second default budget."""
    time = FakeTime()
    dependency = Dependency(httpx.ReadTimeout, time=time, latency=6.0)
    reads = DependencyReads(
        "servers",
        ResilienceSettings(),
        10.0,
        clock=time.clock,
        sleep=time.sleep,
        jitter=lambda: 1.0,
    )
    async with dependency.client() as client:
        response = await read(reads, client)

    # Six seconds are already past the default budget, yet a retry still fits in ten.
    assert response.status_code == 200
    assert len(dependency.requests) == 2
