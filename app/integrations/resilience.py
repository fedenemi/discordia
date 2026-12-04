"""Retry transient failures of idempotent inter-service reads behind a circuit breaker.

Communications asks Servers and Users for a current decision before most realtime
and messaging operations. Those calls are read-only: sending one twice cannot
change state in the owning service, so a failed attempt may be repeated. This
module owns that policy for the HTTP adapters in ``app.integrations``; the
adapters keep their own request shape, response validation and fail-closed
translation. Provider writes (attachment storage, the Datadog exporter) do not
use it and are never retried here.

Two mechanisms work together, one instance per dependency:

- **Retry** covers a short blip such as a restarting instance. Only connection
  errors, timeouts and HTTP 502/503/504 are retried. Any other response, including
  every 4xx denial, is the dependency's answer and is returned at once.
- **Circuit breaker** covers a longer outage. Without it every command would
  wait for its full timeout and retries, and the waiting requests would pile up
  in this process while adding load to a dependency that is trying to recover.

Neither mechanism decides an outcome. A call that is rejected or exhausted ends
as an ``httpx.HTTPError`` or as the dependency's own 5xx response, which each
adapter already translates into its unavailable or denied result.
"""

import asyncio
import logging
import random
import time
from collections.abc import Awaitable, Callable

import httpx

from app.core.config import ResilienceSettings

logger = logging.getLogger(__name__)

_TRANSIENT_STATUS_CODES = frozenset({502, 503, 504})
# ``UnsupportedProtocol`` and ``LocalProtocolError`` are configuration or
# programming errors that a retry cannot fix, so they are not listed.
_TRANSIENT_ERRORS = (httpx.TimeoutException, httpx.NetworkError, httpx.RemoteProtocolError)


class CircuitOpenError(httpx.TransportError):
    """Signal that a call was not sent because its dependency's circuit is open.

    It subclasses ``httpx.TransportError`` on purpose. Every adapter already
    translates ``httpx.HTTPError`` into its fail-closed result, so a rejected
    call cannot reach a code path that an unreachable dependency does not
    already exercise, and no adapter needs a second, breaker-specific branch to
    decide an outcome that could drift into granting access.
    """


class RetryBudgetExceeded(httpx.TimeoutException):
    """Signal that one logical read outlived its total time budget.

    The budget is a hard deadline across attempts and backoff sleeps. Reporting
    it as an ``httpx`` timeout keeps the adapters' existing timeout handling.
    """


class CircuitBreaker:
    """Stop calling a dependency that keeps failing, then test it with one probe.

    States: ``closed`` passes every call and counts consecutive transient
    failures; reaching the threshold moves to ``open``, which rejects calls until
    ``open_seconds`` have passed; the next call then becomes the single
    ``half_open`` probe. A successful probe closes the circuit and a failed one
    opens it again for a full interval.

    The breaker holds no lock because every method runs to completion without
    awaiting on the one event loop that owns it. State is per process: two
    Communications instances learn about an outage independently, which is
    acceptable because each protects only its own waiting requests.

    A response that is not transient counts as success even when it is a 4xx or
    500, because it proves the dependency is reachable and answering quickly.
    State changes are logged at warning level with the dependency name only.
    """

    def __init__(
        self,
        name: str,
        failure_threshold: int,
        open_seconds: float,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.name = name
        self.state = "closed"
        self._failure_threshold = failure_threshold
        self._open_seconds = open_seconds
        self._clock = clock
        self._failures = 0
        self._opened_at = 0.0
        self._probing = False

    def allow(self) -> bool:
        """Admit a call, turning the first call after the open interval into the probe."""
        if self.state == "closed":
            return True
        if self.state == "open":
            if self._clock() - self._opened_at < self._open_seconds:
                return False
            self.state = "half_open"
            logger.warning("Circuit breaker for %s is half-open; sending one probe", self.name)
        if self._probing:
            return False
        self._probing = True
        return True

    def record_success(self) -> None:
        """Forget earlier failures; a successful probe closes the circuit."""
        self._failures = 0
        self._probing = False
        if self.state == "half_open":
            self.state = "closed"
            logger.warning("Circuit breaker for %s closed after a successful probe", self.name)

    def record_failure(self) -> None:
        """Count one transient failure and open the circuit when the limit is reached."""
        if self.state == "open":
            return
        self._failures += 1
        if self.state == "half_open":
            self._open("the probe failed")
        elif self._failures >= self._failure_threshold:
            self._open(f"{self._failures} consecutive transient failures")

    def release_probe(self) -> None:
        """Free the probe slot when a probe ended without an answer or a failure.

        A cancelled probe says nothing about the dependency. Keeping the slot
        would leave the circuit half-open and rejecting every call forever.
        """
        self._probing = False

    def _open(self, reason: str) -> None:
        self.state = "open"
        self._probing = False
        self._opened_at = self._clock()
        logger.warning(
            "Circuit breaker for %s opened (%s); failing fast for %.1f seconds",
            self.name,
            reason,
            self._open_seconds,
        )


class DependencyReads:
    """Run idempotent reads against one dependency under the shared policy.

    The composition root builds one instance per dependency and lends it to every
    adapter that calls that dependency, so they share one breaker: Servers being
    down for channel decisions means it is down for mention decisions too.

    ``run`` receives a zero-argument callable that sends the request, so adapters
    keep building their own ``client.post(...)`` call and each retry repeats
    exactly the same request, headers included. Callers must pass only reads that
    are safe to repeat; nothing here can tell a read from a write.

    The clock, sleep and jitter source are parameters because the delays and the
    open interval are the rule this class implements, and tests must be able to
    assert them without waiting.
    """

    def __init__(
        self,
        name: str,
        settings: ResilienceSettings,
        attempt_timeout_seconds: float = 0.0,
        *,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        jitter: Callable[[], float] = random.random,
    ) -> None:
        self.name = name
        self._settings = settings
        # The budget never undercuts the dependency's configured timeout: an
        # operator who allows one attempt ten seconds must not lose it to a
        # shorter default budget. Retries then only fit after fast failures.
        self._budget_seconds = max(settings.retry_budget_seconds, attempt_timeout_seconds)
        self._clock = clock
        self._sleep = sleep
        self._jitter = jitter
        self.breaker = CircuitBreaker(
            name, settings.breaker_failure_threshold, settings.breaker_open_seconds, clock
        )

    async def run(self, send: Callable[[], Awaitable[httpx.Response]]) -> httpx.Response:
        """Return the dependency's answer, retrying only transient failures.

        Raises ``CircuitOpenError`` without sending when the circuit is open. When
        attempts, the time budget or the breaker end the retries, the last
        transient failure is surfaced unchanged: the 502/503/504 response is
        returned or the transport error is raised, exactly as a single failed
        call would have behaved before this policy existed.
        """
        deadline = self._clock() + self._budget_seconds
        attempt = 0
        while True:
            attempt += 1
            if not self.breaker.allow():
                raise CircuitOpenError(f"{self.name} circuit is open")
            probing = self.breaker.state == "half_open"
            try:
                outcome = await self._attempt(send, deadline)
            except BaseException:
                if probing:
                    self.breaker.release_probe()
                raise
            if not _is_transient(outcome):
                self.breaker.record_success()
                return outcome
            self.breaker.record_failure()
            delay = self._delay(attempt)
            if (
                attempt >= self._settings.retry_max_attempts
                or self.breaker.state != "closed"
                or self._clock() + delay >= deadline
            ):
                return _surface(outcome)
            logger.warning(
                "Transient %s failure (%s); retrying in %.3f seconds (attempt %d of %d)",
                self.name,
                _describe(outcome),
                delay,
                attempt,
                self._settings.retry_max_attempts,
            )
            await self._sleep(delay)

    async def _attempt(
        self, send: Callable[[], Awaitable[httpx.Response]], deadline: float
    ) -> httpx.Response | httpx.TransportError:
        """Send once under the remaining budget and return a response or transient error.

        ``httpx`` applies its timeout to each phase separately, so the remaining
        budget is enforced here as one deadline. A cancellation from an outer
        caller timeout is not caught: the caller's own budget always wins. A
        ``TimeoutError`` that this deadline did not raise is not reinterpreted.
        """
        scope = asyncio.timeout(max(deadline - self._clock(), 0.0))
        try:
            async with scope:
                return await send()
        except _TRANSIENT_ERRORS as error:
            return error
        except TimeoutError as error:
            if not scope.expired():
                raise
            exceeded = RetryBudgetExceeded(f"{self.name} read exceeded its retry budget")
            exceeded.__cause__ = error
            return exceeded

    def _delay(self, attempt: int) -> float:
        """Return the wait before the next attempt: exponential, capped, half jittered.

        The ceiling doubles per attempt up to the configured maximum. The wait is
        drawn from the upper half of that ceiling, so concurrent callers do not
        retry in step while a retry is still never immediate.
        """
        ceiling = min(
            self._settings.retry_max_delay_seconds,
            self._settings.retry_base_delay_seconds * 2 ** (attempt - 1),
        )
        return ceiling * (0.5 + 0.5 * self._jitter())


def _is_transient(outcome: httpx.Response | httpx.TransportError) -> bool:
    """Classify an attempt: transport failure or a gateway-style 502/503/504."""
    if isinstance(outcome, httpx.Response):
        return outcome.status_code in _TRANSIENT_STATUS_CODES
    return True


def _surface(outcome: httpx.Response | httpx.TransportError) -> httpx.Response:
    """Hand the final transient failure to the adapter in its original form."""
    if isinstance(outcome, httpx.Response):
        return outcome
    raise outcome


def _describe(outcome: httpx.Response | httpx.TransportError) -> str:
    """Name a failure for the log without its URL, headers or body."""
    if isinstance(outcome, httpx.Response):
        return f"HTTP {outcome.status_code}"
    return type(outcome).__name__
