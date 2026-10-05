"""Assert the unread contract against the disposable DIS-273 real service stack.

Run this mounted script with the existing Communications image. Public writes,
identities, memberships and snapshots go through Gateway; RabbitMQ capture/replay
contains actual Notifications metadata. The adjacent SQL file owns only explicit
isolated faults and commit barriers. The launcher owns Compose, database admin
access, process faults, keyfiles and cleanup. No normal provider is substituted.

Private 0600 files under /test-state hold credentials and controller requests.
Only fixed case names, safe codes, counters and monotonic timings reach stdout or
result.json. Exceptions are translated at the process boundary without their text.
This protocol driver does not calculate badges or implement App refetch scheduling:
browser/Android navigation, late results, GET bounds and latency remain UI gates.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import json
import logging
import os
import secrets
import time
from collections import Counter, deque
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from uuid import UUID, uuid4

import aio_pika
import httpx
from websockets.asyncio.client import connect

ROOT = Path("/test-state")
EXCHANGE = "discordia.notifications.unread"
CHANGED = "notifications.unread.changed.v1"
CASES = (
    "handoff", "snapshot-race", "fanout", "channel-read", "mark-all",
    "later-arrival", "partial-mark-all", "duplicate-reorder", "disconnect",
    "process-restart", "notifications-restart", "broker-restart", "publisher-pending",
    "denied-scope", "denied-channel", "user-scope", "membership-loss",
    "rejoin-incarnation", "logout", "idle", "burst", "regression",
)
SERVER_FIELDS = {
    "ready": {"type", "request_id", "subscription_id", "generation", "server_ids"},
    "unsubscribed": {"type", "request_id", "subscription_id", "generation", "server_ids"},
    "invalidate": {"type", "subscription_id", "server_id", "delivery_seq"},
    "scope_revoked": {"type", "subscription_id", "server_id", "delivery_seq"},
    "heartbeat": {"type", "subscription_id", "publisher_epoch", "heartbeat_seq",
                  "delivery_seq", "healthy"},
}


class Failure(Exception):
    """Carry only a test-owned safe code; upstream messages must never be attached."""


def monotonic_ns():
    """Use the shared Docker kernel boot clock for cross-container observations.

    PostgreSQL's existing shell can bracket psql reads with /proc/uptime (10ms
    precision) without a Python/SQL driver. WSL-host monotonic origins differ;
    controller sampling must run inside this same Docker engine's containers.
    """
    return time.clock_gettime_ns(time.CLOCK_BOOTTIME)


def require(condition, code):
    if not condition:
        raise Failure(code)


def private_write(name, value):
    """Atomically replace a restricted file so polling never reads partial JSON.

    The launcher supplies a task-owned Linux directory, mode 0700, writable by the
    probe UID. Refuse a symlink directory/file; cleanup remains the launcher's job.
    Never use a shared development environment or copy these files to evidence.
    """
    require(ROOT.is_dir() and not ROOT.is_symlink(), "state_directory")
    require(ROOT.stat().st_mode & 0o077 == 0, "state_permissions")
    target = ROOT / name
    require(not target.is_symlink(), "state_symlink")
    temporary = ROOT / (name + ".tmp")
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as output:
        json.dump(value, output)
    os.replace(temporary, target)


def load(name):
    """Read controller/state data without reflecting paths or values on failure."""
    path = ROOT / name
    require(not path.is_symlink() and path.stat().st_mode & 0o077 == 0, "state_permissions")
    return json.loads(path.read_text(encoding="utf-8"))


def uuid(value):
    require(isinstance(value, str) and str(UUID(value)) == value, "wire_uuid")
    return value


def counter(value, positive=False):
    require(isinstance(value, str) and value.isascii() and value.isdecimal(), "wire_counter")
    number = int(value)
    require(str(number) == value and int(positive) <= number <= 2**63 - 1, "wire_counter")
    return number


class Probe:
    """Own finite assertions and safe controller barriers, never service lifecycle.

    A controller request is an explicit allowlisted fault/barrier. Each response
    must match its request number, status and proof fields before a case proceeds.
    One run writes state; concurrent activity CLI calls read it without replacing
    credentials. Request deadlines bound the whole scenario, including faults.
    """

    def __init__(self, preparing=False):
        self.state = {}
        self.preparing = preparing
        self.case = "prepare"
        self.results = []
        self.requests = 0
        self.http_counts = Counter()
        self.inflight = Counter()
        self.peak = Counter()
        self.latencies = []
        self.background_failed = False
        self.client = httpx.AsyncClient(
            base_url=os.environ.get("TEST_GATEWAY_HTTP_URL", "http://gateway:8000"),
            timeout=4, trust_env=False, follow_redirects=False,
        )

    async def http(self, actor, method, path, body=None, expected=(200,)):
        """Keep response bodies private and record only bounded request counters.

        Ordinary requests are never retried invisibly. Preparation alone explicitly
        waits for eventual membership projection. Unread concurrency here describes
        this driver, not the unchanged Web or Android process.
        Preparation allows 5s connect/15s I/O within 20s total for Gateway cold
        starts; the prepare command also has a 180s outer cap.
        """
        headers = {}
        if actor is not None:
            headers["Authorization"] = "Bearer " + self.state["sessions"][actor]["access_token"]
        scope = path if path.endswith("/unread") else "other"
        self.http_counts[scope] += 1
        self.inflight[scope] += 1
        self.peak[scope] = max(self.peak[scope], self.inflight[scope])
        try:
            async with asyncio.timeout(20 if self.preparing else None):
                response = await self.client.request(method, path, json=body, headers=headers,
                    timeout=httpx.Timeout(15, connect=5) if self.preparing else 4)
            require(response.status_code in expected, "http_status")
            require(len(response.content) <= 512 * 1024, "http_size")
            return response.status_code, response.json() if response.content else None
        finally:
            self.inflight[scope] -= 1

    async def controller(self, action, *, scope=None, **data):
        """Wait for a numbered launcher proof, failing closed on absent execution.

        Scoped calls accept an internal fixture but serialize only its stable
        index in state.scopes (0 or 1); fixture dictionaries never cross this edge.
        Requests contain only fixture UUIDs/sequences and safe action names. A
        response is not platform evidence. In particular a commit barrier needs
        owning PostgreSQL observation, and topology needs actual broker records.
        """
        require(not self.background_failed, "background_boundary")
        if scope is not None:
            data["scope"] = self.state["scopes"].index(scope)
        self.requests += 1
        number = self.requests
        private_write(f"request-{number:04}.json", {
            "version": 1, "id": number, "case": self.case, "action": action, "data": data,
        })
        print(json.dumps({"status": "waiting", "case": self.case, "stage": number}), flush=True)
        async with asyncio.timeout(75):
            while not (ROOT / f"resume-{number:04}.json").exists():
                await asyncio.sleep(0.025)
        answer = load(f"resume-{number:04}.json")
        require(answer.get("id") == number and answer.get("status") == "done", "controller_failed")
        return answer.get("proof", {})

    async def snapshot(self, scope, actor="a", expected=None):
        """Read only Notifications truth and enforce its closed, value-free snapshot.

        No client arithmetic is used; expected IDs come from task-owned resources.
        """
        _, value = await self.http(actor, "GET", f"/api/v1/notifications/servers/{scope['server_id']}/unread")
        require(set(value) == {"server_id", "has_unread", "unread_channel_ids"}, "snapshot_fields")
        channels = value["unread_channel_ids"]
        require(value["server_id"] == scope["server_id"] and type(value["has_unread"]) is bool,
                "snapshot_identity")
        require(isinstance(channels, list) and len(channels) <= 10000, "snapshot_bounds")
        require(channels == sorted(set(channels)) and all(uuid(item) for item in channels),
                "snapshot_channels")
        require(value["has_unread"] == bool(channels), "snapshot_boolean")
        if expected is not None:
            require(set(channels) == set(expected), "snapshot_state")
        return value

    def passed(self, case, **metrics):
        """Write only fixed test metadata; scopes and all payloads stay private."""
        require(case in CASES, "case_name")
        self.results.append({"case": case, "status": "passed", "at_ns": monotonic_ns(),
                             **metrics})
        private_write("result.json", {"version": 1, "status": "running", "cases": self.results,
                                      "platform_evidence": "pending"})
        print(json.dumps(self.results[-1]), flush=True)

    async def prepare(self):
        """Create task accounts and real invitation memberships through Gateway.

        Preparation must run exactly once in a new disposable project. Random
        account suffixes avoid existing resources, but it must never target a
        personal stack. Passwords and all issued sessions remain in private state.
        """
        require(not (ROOT / "state.json").exists(), "already_prepared")
        self.state = {"version": 1, "sessions": {}, "accounts": {}, "scopes": []}
        suffix = uuid4().hex
        for actor in ("owner", "a", "outsider"):
            account = {"email": f"dis273-{actor}-{suffix}@example.com",
                       "password": "Study9-" + secrets.token_urlsafe(24)}
            _, session = await self.http(None, "POST", "/api/v1/users", {
                **account, "display_name": "Acceptance learner", "refresh_token_delivery": "body",
            }, (201,))
            self.state["accounts"][actor] = account
            self.state["sessions"][actor] = session
        _, self.state["sessions"]["b"] = await self.http(None, "POST", "/api/v1/users/sessions", {
            **self.state["accounts"]["a"], "refresh_token_delivery": "body",
        }, (201,))
        for _ in range(2):
            _, created = await self.http("owner", "POST", "/api/v1/servers", {
                "name": "Unread acceptance", "request_id": str(uuid4()),
            }, (201,))
            server = created["server"]
            scope = {"server_id": server["id"], "role_id": server["default_role_id"],
                     "channel_id": next(c["id"] for c in created["channels"] if c["kind"] == "text")}
            _, second = await self.http("owner", "POST", f"/api/v1/servers/{scope['server_id']}/channels",
                                       {"name": "nonselected", "kind": "text"}, (201,))
            scope["second_channel_id"] = second["id"]
            await self.join(scope)
            self.state["scopes"].append(scope)
        self.state["scopes"].sort(key=lambda item: item["server_id"])
        self.state["fault_membership_id"] = str(uuid4())
        private_write("state.json", self.state)
        private_write("fixtures.json", {
            "version": 1, "user_id": self.state["sessions"]["a"]["identity"]["user_id"],
            "fault_membership_id": self.state["fault_membership_id"], "scopes": self.state["scopes"],
        })
        for scope in self.state["scopes"]:
            for attempt in range(40):
                code, _ = await self.http("a", "GET",
                    f"/api/v1/notifications/servers/{scope['server_id']}/unread", expected=(200, 503))
                if code == 200:
                    break
                await asyncio.sleep(0.25)
            else:
                raise Failure("membership_projection_timeout")
        private_write("prepared.json", {"version": 1, "status": "ready"})
        print(json.dumps({"status": "ready", "case": "prepare"}), flush=True)

    async def join(self, scope):
        """Use real redemption so Servers and Notifications produce the join state."""
        _, invitation = await self.http("owner", "POST",
            f"/api/v1/servers/{scope['server_id']}/invitations", {}, (201,))
        fragment = parse_qs(urlsplit(invitation["invite_url"]).fragment)
        require(set(fragment) == {"token"} and len(fragment["token"]) == 1, "invitation_shape")
        _, joined = await self.http("a", "POST", "/api/v1/servers/invitations/redeem",
                                    {"token": fragment["token"][0]}, (200, 201))
        require(joined["server_id"] == scope["server_id"], "join_scope")
        scope["membership_id"] = joined["membership_id"]

    async def message(self, scope, channel=None, subscribe=True):
        """Persist real chat through /ws and retain only its acknowledged sequence.

        The owner bypasses the member's temporarily removed view grant by Servers
        policy. Broker failure can follow the durable acknowledgement; the later
        owning-PostgreSQL barrier must not confuse MongoDB commit with projection.
        """
        channel = channel or scope["channel_id"]
        token = self.state["sessions"]["owner"]["access_token"]
        async with connect(os.environ.get("TEST_GATEWAY_WEBSOCKET_URL", "ws://gateway:8000/ws"),
                           additional_headers={"Authorization": "Bearer " + token},
                           open_timeout=4, max_size=512 * 1024) as socket:
            require(json.loads(await asyncio.wait_for(socket.recv(), 4)) == {"type": "connected"},
                    "chat_connected")
            if subscribe:
                await socket.send(json.dumps({"type": "subscribe", "channel_id": channel}))
                require(json.loads(await asyncio.wait_for(socket.recv(), 4))["type"] == "subscribed",
                        "chat_subscribed")
            started = monotonic_ns()
            await socket.send(json.dumps({"type": "send_message", "server_id": scope["server_id"],
                "channel_id": channel, "client_message_id": str(uuid4()), "content": "Acceptance activity"}))
            async with asyncio.timeout(5):
                while True:
                    response = json.loads(await socket.recv())
                    if response["type"] == "message_ack":
                        message = response["message"]
                        require(message["channel_id"] == channel and message["server_id"] == scope["server_id"],
                                "chat_identity")
                        return {"sequence": str(message["sequence"]), "started_ns": started,
                                "ack_ns": monotonic_ns(), "channel_id": channel}
                    require(response["type"] != "error", "chat_write")

    async def committed(self, scope, message):
        proof = await self.controller("activity-committed", scope=scope, server_id=scope["server_id"],
            channel_id=message["channel_id"], sequence=message["sequence"])
        require(proof.get("committed") is True, "projection_not_committed")
        return proof

    async def read(self, scope, message, actor="a"):
        await self.http(actor, "PUT",
            f"/api/v1/notifications/servers/{scope['server_id']}/channels/{message['channel_id']}/read-progress",
            {"sequence": message["sequence"]})


class Feed:
    """Observe strict controls and ACK received counters on one real session socket.

    The reader never issues unread GETs or mutates badge state. A bounded private
    ring retains observations for negative assertions; overflow fails the test.
    Closing/replacing this driver is protocol evidence only, not App isolation.
    """

    def __init__(self, probe, actor):
        self.probe = probe
        self.actor = actor
        self.frames = []
        self.subscription = None
        self.delivery = 0
        self.heartbeat = None
        self.error = None
        self.closed = False
        self.socket = None
        self.reader = None

    async def open(self, scopes):
        token = self.probe.state["sessions"][self.actor]["access_token"]
        self.socket = await connect(os.environ.get("TEST_GATEWAY_WEBSOCKET_URL", "ws://gateway:8000/ws"),
            additional_headers={"Authorization": "Bearer " + token}, open_timeout=4, max_size=8192)
        require(json.loads(await asyncio.wait_for(self.socket.recv(), 4)) == {"type": "connected"},
                "feed_connected")
        self.reader = asyncio.create_task(self.receive())
        request = str(uuid4())
        await self.socket.send(json.dumps({"type": "notification.subscribe.v1", "request_id": request,
                                          "generation": "1", "server_ids": scopes}))
        frame = await self.wait(lambda f: f.get("request_id") == request and
                               f["type"] == "notification.ready.v1", timeout=5)
        require(frame["server_ids"] == scopes and frame["generation"] == "1", "ready_scope")
        return self

    async def receive(self):
        """Fail closed on payload leaks, sequence gaps and frames for another subscription.

        Heartbeat high-water never fabricates receipt. The ACK contains only actual
        received state controls and the last checkpoint seen. Reader failures are
        translated to a fixed code and surfaced by every wait/assertion.
        """
        try:
            async for raw in self.socket:
                require(len(raw.encode() if isinstance(raw, str) else raw) <= 8192, "control_size")
                frame = json.loads(raw)
                if frame.get("type") == "error":
                    require(frame.get("code") == "forbidden", "socket_error")
                    continue
                require(frame.get("type", "").startswith("notification."), "unexpected_control")
                kind = frame["type"].removeprefix("notification.").removesuffix(".v1")
                if kind in SERVER_FIELDS:
                    require(set(frame) == SERVER_FIELDS[kind], "control_fields")
                elif kind == "recovery_required":
                    selector = {"all"} if "all" in frame else {"server_ids"}
                    require(set(frame) == {"type", "subscription_id", "reason", "delivery_seq"} | selector,
                            "control_fields")
                    require(frame["reason"] in {"source_gap", "queue_reset", "overflow", "publisher_stale",
                                               "provider_unavailable"}, "control_reason")
                    require(frame.get("all") is True or bool(frame.get("server_ids")), "control_selector")
                elif kind == "error":
                    expected = {"type", "request_id", "code", "retryable"}
                    if frame.get("code") == "invalid_scope":
                        expected.add("server_id")
                    require(set(frame) == expected, "control_fields")
                else:
                    raise Failure("unknown_control")
                if "subscription_id" in frame:
                    uuid(frame["subscription_id"])
                    if self.subscription is None:
                        require(kind == "ready", "ready_before_control")
                        self.subscription = frame["subscription_id"]
                    require(frame["subscription_id"] == self.subscription, "subscription_identity")
                if kind in {"invalidate", "scope_revoked", "recovery_required"}:
                    require(counter(frame["delivery_seq"], True) == self.delivery + 1, "delivery_gap")
                    self.delivery += 1
                if kind == "heartbeat":
                    require(type(frame["healthy"]) is bool and
                            counter(frame["delivery_seq"]) == self.delivery, "heartbeat_gap")
                    self.heartbeat = {"publisher_epoch": uuid(frame["publisher_epoch"]),
                                      "heartbeat_seq": frame["heartbeat_seq"]}
                    counter(frame["heartbeat_seq"], True)
                require(len(self.frames) < 4096, "observation_overflow")
                self.frames.append((monotonic_ns(), frame))
                if kind in {"invalidate", "scope_revoked", "recovery_required", "heartbeat"}:
                    await self.socket.send(json.dumps({"type": "notification.ack.v1",
                        "subscription_id": self.subscription, "delivery_seq": str(self.delivery),
                        **(self.heartbeat or {})}))
        except Failure as failure:
            self.error = str(failure)
        except Exception:
            # Transport close is expected during controlled faults/logout. Other
            # cases explicitly require an open reader and surface its safe code.
            self.closed = True
        finally:
            self.closed = True

    async def wait(self, predicate, after=0, timeout=12):
        async with asyncio.timeout(timeout):
            while True:
                require(self.error is None, self.error or "reader_failed")
                for at, frame in self.frames:
                    if at >= after and predicate(frame):
                        return frame
                require(not self.closed, "feed_closed")
                await asyncio.sleep(0.025)

    def changes(self, server, after):
        require(self.error is None, self.error or "reader_failed")
        return [(at, f) for at, f in self.frames if at >= after and
                f["type"] in {"notification.invalidate.v1", "notification.scope_revoked.v1"} and
                f["server_id"] == server]

    async def dirty(self, server, after):
        return await self.wait(lambda f: f["type"] == "notification.invalidate.v1" and
                               f["server_id"] == server, after)

    async def healthy(self, after=0):
        await self.wait(lambda f: f["type"] == "notification.heartbeat.v1" and f["healthy"] is True,
                        after, timeout=45)

    async def close(self):
        if self.socket is not None:
            await self.socket.close()
        if self.reader is not None:
            await self.reader


class Capture:
    """Capture exact real publications, then redeliver only their original bytes.

    The extra exclusive test queue is a recorder, never a normal producer or a
    replacement Communications queue. It binds only the changed key. Capture is
    bounded, contains metadata only, and closes before broker interruption.
    """

    def __init__(self):
        self.events = deque(maxlen=512)
        self.error = None

    async def open(self):
        self.connection = await aio_pika.connect(
            host=os.environ["RABBITMQ_HOST"], port=int(os.environ.get("RABBITMQ_PORT", "5672")),
            login=os.environ["RABBITMQ_USER"], password=os.environ["RABBITMQ_PASSWORD"],
            virtualhost=os.environ.get("RABBITMQ_VIRTUAL_HOST", "/"), timeout=4,
        )
        self.channel = await self.connection.channel(publisher_confirms=True)
        await self.channel.set_qos(prefetch_count=1)
        self.exchange = await self.channel.get_exchange(EXCHANGE, ensure=True)
        self.queue = await self.channel.declare_queue("dis273.probe." + uuid4().hex,
                                                     exclusive=True, auto_delete=True)
        await self.queue.bind(self.exchange, CHANGED)
        await self.queue.consume(self.receive)
        return self

    async def receive(self, message):
        try:
            async with message.process():
                event = json.loads(message.body)
                require(set(event) == {"id", "type", "occurred_at", "payload"} and
                        event["type"] == CHANGED and len(message.body) <= 4096, "broker_envelope")
                payload = event["payload"]
                require(set(payload) <= {"change", "server_id", "channel_id", "recipient_user_id",
                                         "membership_id", "scope_epoch", "scope_revision"}, "broker_fields")
                self.events.append((message.body, event))
        except Exception:
            self.error = "broker_capture"

    async def event(self, change, scope, after_revision=0, channel=None):
        async with asyncio.timeout(12):
            while True:
                require(self.error is None, "broker_capture")
                for raw, event in reversed(self.events):
                    payload = event["payload"]
                    if payload["change"] == change and payload["server_id"] == scope["server_id"] and \
                            int(payload["scope_revision"]) > after_revision and \
                            (channel is None or payload.get("channel_id") == channel):
                        return raw, event
                await asyncio.sleep(0.025)

    async def replay(self, raw):
        await self.exchange.publish(aio_pika.Message(body=raw, content_type="application/json",
            delivery_mode=aio_pika.DeliveryMode.PERSISTENT), routing_key=CHANGED, mandatory=True, timeout=4)

    async def close(self):
        await self.connection.close()


async def activity(probe, feeds, scope, channel=None):
    """Bracket the PostgreSQL commit before sending, then observe both live copies.

    The launcher samples the owning activity row on the same Linux monotonic clock.
    The last negative/first positive observations bound commit time, with at most
    250ms sampling uncertainty. An observation begun after delivery is insufficient.
    These are control latencies; actual badge latencies remain platform gates.
    """
    await healthy_set(feeds)
    await probe.controller("arm-commit", scope=scope, channel_id=channel or scope["channel_id"])
    message = await probe.message(scope, channel)
    proof = await probe.committed(scope, message)
    lower, upper = proof.get("commit_lower_ns"), proof.get("commit_upper_ns")
    require(type(lower) is int and type(upper) is int, "commit_sampling")
    lower = max(lower, message["started_ns"])
    require(lower <= upper and upper - lower <= 250_000_000, "commit_sampling")
    observed = []
    for feed in feeds:
        await feed.dirty(scope["server_id"], message["started_ns"])
        at = min(at for at, f in feed.changes(scope["server_id"], message["started_ns"])
                 if f["type"] == "notification.invalidate.v1")
        require(at >= lower, "commit_clock")
        observed.append({"message_submit_to_control_ms": (at - message["started_ns"]) / 1_000_000,
                         "commit_to_control_min_ms": max(0, at - upper) / 1_000_000,
                         "commit_to_control_max_ms": (at - lower) / 1_000_000})
    probe.latencies.append({"case": probe.case, "scope": probe.state["scopes"].index(scope),
                            "sessions": observed, "sampling_ms": (upper - lower) / 1_000_000})
    return message


async def healthy_set(feeds):
    since = monotonic_ns()
    for feed in feeds:
        await feed.healthy(since)


async def start_feeds(probe):
    ids = [s["server_id"] for s in probe.state["scopes"]]
    feeds = [Feed(probe, "a"), Feed(probe, "b")]
    for feed in feeds:
        await feed.open(ids)
    return feeds


async def basic_cases(probe, feeds, capture):
    """Check ready handoff, nonselected scopes, reads and persisted chat history."""
    first, second = probe.state["scopes"]
    probe.case = "handoff"
    proof = await probe.controller("topology")
    require(all(proof.get(key) is True for key in ("one_broker", "two_process_queues", "exact_bindings",
        "exclusive_auto_delete", "reject_publish_4096", "distinct_connections")), "broker_topology")
    message = await activity(probe, feeds, first, first["second_channel_id"])
    await probe.snapshot(first, expected=[first["second_channel_id"]])
    probe.passed("handoff")
    probe.case = "fanout"
    await activity(probe, feeds, second)
    await probe.snapshot(second, expected=[second["channel_id"]])
    probe.passed("fanout", sessions=2, scopes=2)
    probe.case = "channel-read"
    before = monotonic_ns()
    await probe.read(first, message)
    await feeds[1].dirty(first["server_id"], before)
    await probe.snapshot(first, actor="b", expected=[])
    probe.passed("channel-read")
    probe.case = "mark-all"
    before = monotonic_ns()
    await probe.http("a", "POST", "/api/v1/notifications/read-all", expected=(204,))
    await feeds[1].dirty(second["server_id"], before)
    for scope in (first, second):
        await probe.snapshot(scope, actor="b", expected=[])
    probe.passed("mark-all")
    probe.case = "later-arrival"
    later = await activity(probe, feeds, first)
    await probe.snapshot(first, actor="b", expected=[first["channel_id"]])
    probe.passed("later-arrival")
    probe.case = "regression"
    _, history = await probe.http("a", "GET", f"/api/v1/messages/channels/{first['channel_id']}")
    require(any(str(item["sequence"]) == later["sequence"] for item in history["items"]), "history_missing")
    await probe.read(first, later)
    await probe.snapshot(first, expected=[])
    probe.passed("regression")


async def race_case(probe, feeds):
    """Hold a real SQL read while a newer activity commit and live dirty signal occur.

    The controller must see an actual PostgreSQL lock wait; scheduling an asyncio
    task is insufficient proof that a read is outstanding. It must release within
    the unchanged four-second HTTP deadline. The subsequent snapshot is authority.
    """
    probe.case = "snapshot-race"
    scope = probe.state["scopes"][0]
    await healthy_set(feeds)
    await probe.controller("snapshot-lock")
    pending = asyncio.create_task(probe.snapshot(scope))
    try:
        proof = await probe.controller("snapshot-waiting")
        require(proof.get("waiting") is True and not pending.done(), "snapshot_not_outstanding")
        message = await probe.message(scope)
        await probe.committed(scope, message)
        require(not pending.done(), "snapshot_finished_before_commit")
        await feeds[1].dirty(scope["server_id"], message["started_ns"])
        require(not pending.done(), "snapshot_finished_before_signal")
        await probe.controller("snapshot-release")
        await pending
        await probe.snapshot(scope, actor="b", expected=[scope["channel_id"]])
    finally:
        if not pending.done():
            pending.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await pending
        await probe.controller("snapshot-release")
    probe.passed("snapshot-race")


async def partial_case(probe, feeds):
    """Keep earlier commits on 503, and preserve a later arrival above its cutoff."""
    probe.case = "partial-mark-all"
    first, second = probe.state["scopes"]
    earlier = await activity(probe, feeds, first)
    await activity(probe, feeds, second)
    await probe.controller("partial-on", scope=second)
    pending = None
    try:
        await probe.controller("partial-lock", scope=second)
        before = monotonic_ns()
        pending = asyncio.create_task(probe.http("a", "POST", "/api/v1/notifications/read-all",
                                                expected=(503,)))
        proof = await probe.controller("earlier-read-committed", scope=first, sequence=earlier["sequence"])
        require(proof.get("committed") is True and not pending.done(), "partial_commit_missing")
        await feeds[1].dirty(first["server_id"], before)
        later = await probe.message(first)
        await probe.committed(first, later)
        require(not pending.done(), "later_arrival_not_concurrent")
        await probe.controller("partial-release", scope=second)
        await pending
        await probe.snapshot(first, actor="b", expected=[first["channel_id"]])
    finally:
        await probe.controller("partial-release", scope=second)
        if pending is not None and not pending.done():
            pending.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await pending
        await probe.controller("partial-off", scope=second)
    # Retry clears the restored scope and all currently captured later activity.
    await probe.http("a", "POST", "/api/v1/notifications/read-all", expected=(204,))
    for scope in (first, second):
        await probe.snapshot(scope, expected=[])
    probe.passed("partial-mark-all", http_status=503)


async def duplicate_case(probe, feeds, capture):
    """Replay two actual revisions in reverse order without manufacturing a revision."""
    probe.case = "duplicate-reorder"
    scope = probe.state["scopes"][0]
    await activity(probe, feeds, scope)
    older, old_event = await capture.event("channel_activity", scope, channel=scope["channel_id"])
    await activity(probe, feeds, scope)
    newer, _ = await capture.event("channel_activity", scope,
                                  int(old_event["payload"]["scope_revision"]), channel=scope["channel_id"])
    await healthy_set(feeds)
    await asyncio.sleep(0.5)
    before = monotonic_ns()
    await capture.replay(newer)
    await capture.replay(older)
    await capture.replay(newer)
    await asyncio.sleep(2.5)
    for feed in feeds:
        require(not feed.changes(scope["server_id"], before), "duplicate_outward_control")
        require(not feed.closed, "duplicate_closed")
    await probe.snapshot(scope, expected=[scope["channel_id"]])
    probe.passed("duplicate-reorder", redeliveries=3)


async def outage_cases(probe, feeds, capture):
    """Exercise transport/process/source faults with real durable writes and recovery.

    Stop/start actions apply only to the launcher's unique project. Data is retained
    across faults. Notifications/broker-off chat writes count as MongoDB commits
    until the owning projection barrier succeeds after restore.
    """
    scope = probe.state["scopes"][0]
    probe.case = "process-restart"
    await probe.controller("process-stop")
    await asyncio.sleep(1)
    # Exactly one old observing socket dies. This demonstrates connection ownership
    # on different processes, instead of assuming Kong round-robin implies it.
    require(sum(feed.closed for feed in feeds) == 1, "process_ownership")
    await probe.controller("process-start")
    for feed in feeds:
        await feed.close()
    feeds[:] = await start_feeds(probe)
    await probe.snapshot(scope, expected=[scope["channel_id"]])
    await activity(probe, feeds, scope)
    probe.passed("process-restart", distinct_socket_owners=2)
    probe.case = "disconnect"
    await feeds[1].close()
    missed = await probe.message(scope)
    await probe.committed(scope, missed)
    feeds[1] = await Feed(probe, "b").open([s["server_id"] for s in probe.state["scopes"]])
    await probe.snapshot(scope, actor="b", expected=[scope["channel_id"]])
    await activity(probe, feeds, scope)
    probe.passed("disconnect")
    for case, stop, start in (
        ("notifications-restart", "notifications-stop", "notifications-start"),
        ("broker-restart", "broker-stop", "broker-start"),
    ):
        probe.case = case
        if case == "broker-restart":
            await capture.close()
        since = monotonic_ns()
        await probe.controller(stop)
        if case == "notifications-restart":
            await feeds[0].wait(lambda f: (f["type"] == "notification.heartbeat.v1" and
                                         f["healthy"] is False) or
                               f["type"] == "notification.recovery_required.v1", since)
        else:
            await asyncio.sleep(1)
            require(all(feed.closed for feed in feeds), "broker_socket_not_closed")
        missed = await probe.message(scope, subscribe=case != "broker-restart")
        await probe.controller(start)
        await probe.committed(scope, missed)
        for feed in feeds:
            await feed.close()
        feeds[:] = await start_feeds(probe)
        await probe.snapshot(scope, actor="b", expected=[scope["channel_id"]])
        await healthy_set(feeds)
        await activity(probe, feeds, scope)
        if case == "broker-restart":
            await capture.open()
        probe.passed(case)
    probe.case = "publisher-pending"
    await probe.controller("publisher-off")
    missed = await probe.message(scope)
    await probe.committed(scope, missed)
    proof = await probe.controller("pending-committed", scope=scope)
    require(proof.get("pending") is True, "pending_not_retained")
    await probe.snapshot(scope, expected=[scope["channel_id"]])
    since = monotonic_ns()
    await probe.controller("publisher-on")
    for feed in feeds:
        if feed.closed:
            await feed.close()
    if any(feed.closed for feed in feeds):
        for feed in feeds:
            await feed.close()
        feeds[:] = await start_feeds(probe)
    for feed in feeds:
        await feed.healthy(since)
    await activity(probe, feeds, scope)
    probe.passed("publisher-pending")


async def isolation_cases(probe, feeds, capture):
    """Check live recipient denial, authoritative rechecks, rejoin and real logout."""
    first, second = probe.state["scopes"]
    probe.case = "denied-scope"
    denied = Feed(probe, "outsider")
    token = probe.state["sessions"]["outsider"]["access_token"]
    denied.socket = await connect(os.environ.get("TEST_GATEWAY_WEBSOCKET_URL", "ws://gateway:8000/ws"), additional_headers={"Authorization": "Bearer " + token}, open_timeout=4)
    require(json.loads(await asyncio.wait_for(denied.socket.recv(), 4))["type"] == "connected", "feed_connected")
    denied.reader = asyncio.create_task(denied.receive())
    try:
        request = str(uuid4())
        unknown = str(uuid4())
        await denied.socket.send(json.dumps({"type": "notification.subscribe.v1", "generation": "1",
                                            "request_id": request, "server_ids": [first["server_id"], unknown]}))
        for sid in (first["server_id"], unknown):
            await denied.wait(lambda f: f["type"] == "notification.error.v1" and f["request_id"] == request and f.get("server_id") == sid and
                              f["code"] == "invalid_scope" and f["retryable"] is False)
        require(denied.subscription is None, "denied_subscription")
        await probe.http("outsider", "GET", f"/api/v1/notifications/servers/{first['server_id']}/unread", expected=(404,))
    finally:
        await denied.close()
    probe.passed("denied-scope")
    probe.case = "denied-channel"
    await probe.controller("permission-off", scope=second)
    try:
        await asyncio.sleep(0.5)
        since = monotonic_ns()
        message = await probe.message(second)
        await probe.committed(second, message)
        await asyncio.sleep(2.5)
        for feed in feeds:
            require(not any(f["type"] == "notification.invalidate.v1" for _, f in feed.changes(second["server_id"], since)), "denied_activity_delivered")
        await probe.http("a", "GET", f"/api/v1/notifications/servers/{second['server_id']}/unread", expected=(404,))
    finally:
        await probe.controller("permission-on", scope=second)
    for feed in feeds:
        await feed.close()
    feeds[:] = await start_feeds(probe)
    probe.passed("denied-channel")
    probe.case = "user-scope"
    owner = await Feed(probe, "owner").open([first["server_id"]])
    try:
        message = await activity(probe, feeds, first)
        await owner.dirty(first["server_id"], message["started_ns"])
        await asyncio.sleep(0.5)
        since = monotonic_ns()
        await probe.read(first, message)
        await feeds[1].dirty(first["server_id"], since)
        captured, _ = await capture.event("channel_read", first, channel=first["channel_id"])
        await asyncio.sleep(2.5)
        require(not owner.changes(first["server_id"], since), "other_user_read_delivered")
    finally:
        await owner.close()
    probe.passed("user-scope")
    probe.case = "membership-loss"
    old_membership = first["membership_id"]
    since = monotonic_ns()
    await probe.controller("membership-remove", scope=first)
    for feed in feeds:
        await feed.wait(lambda f: f["type"] == "notification.scope_revoked.v1" and f["server_id"] == first["server_id"], since, timeout=35)
    await probe.http("a", "GET", f"/api/v1/notifications/servers/{first['server_id']}/unread", expected=(404,))
    probe.passed("membership-loss", evidence="access_recheck")
    probe.case = "rejoin-incarnation"
    await probe.join(first)
    require(first["membership_id"] != old_membership, "membership_reused")
    for feed in feeds:
        await feed.close()
    # Clear process revision caches, so ignoring the old event cannot pass merely
    # because it is a duplicate already seen by that process before the rejoin.
    await probe.controller("unread-processes-restart")
    feeds[:] = await start_feeds(probe)
    await healthy_set(feeds)
    await asyncio.sleep(0.5)
    since = monotonic_ns()
    await capture.replay(captured)
    await asyncio.sleep(2.5)
    require(all(not feed.changes(first["server_id"], since) for feed in feeds), "old_incarnation_delivered")
    # Real join projection can take a short bounded time to arrive.
    for _ in range(40):
        code, _ = await probe.http("a", "GET", f"/api/v1/notifications/servers/{first['server_id']}/unread", expected=(200, 503))
        if code == 200:
            break
        await asyncio.sleep(0.25)
    else:
        raise Failure("rejoin_projection_timeout")
    await activity(probe, feeds, first)
    probe.passed("rejoin-incarnation")


async def bounds_cases(probe, feeds):
    """Clear current-membership historical unread with public mark-all and strict snapshots.
    Settle ACKed controls before measurement; burst accepts scoped source_gap. App GET bounds remain UI gates.
    """
    first, second = probe.state["scopes"]
    probe.case = "idle"
    signal_types = {"notification.invalidate.v1", "notification.recovery_required.v1"}
    baseline = monotonic_ns()
    await probe.http("a", "POST", "/api/v1/notifications/read-all", expected=(204,))
    for feed in feeds:
        await feed.wait(lambda f: f["type"] in signal_types and (f.get("server_id") == first["server_id"] or first["server_id"] in f.get("server_ids", [])), baseline)
    for scope in (first, second):
        await probe.snapshot(scope, expected=[])
    await asyncio.sleep(2.5)
    await healthy_set(feeds)
    since = monotonic_ns()
    before_reads = sum(v for k, v in probe.http_counts.items() if k != "other")
    await asyncio.sleep(30)
    require(all(not feed.closed and feed.error is None for feed in feeds), "idle_closed")
    for feed in feeds:
        heartbeats = [f for at, f in feed.frames if at >= since and f["type"] == "notification.heartbeat.v1"]
        require(len(heartbeats) >= 10 and all(f["healthy"] for f in heartbeats), "idle_unhealthy")
        require(not any(at >= since and f["type"] in {"notification.invalidate.v1", "notification.recovery_required.v1"} for at, f in feed.frames), "idle_state_control")
    require(sum(v for k, v in probe.http_counts.items() if k != "other") == before_reads, "driver_idle_reads")
    probe.passed("idle", duration_seconds=30, driver_unread_gets=0, baseline="current_membership_empty", baseline_scopes=2)
    probe.case = "burst"
    since = monotonic_ns()
    messages = [await probe.message(first) for _ in range(8)]
    await probe.committed(first, messages[-1])
    for feed in feeds:
        await feed.wait(lambda f: f["type"] in signal_types, since)
        await asyncio.sleep(2.5)
        signals = [f for at, f in feed.frames if at >= since and f["type"] in signal_types]
        require(len(feed.changes(first["server_id"], since)) + sum(f["type"] == "notification.recovery_required.v1" for f in signals) <= 8, "burst_controls_unbounded")
        require(all(f.get("all") is not True and f.get("reason", "source_gap") == "source_gap" for f in signals), "burst_degraded_recovery")
        require(all(f.get("server_id") == first["server_id"] or f.get("server_ids") == [first["server_id"]] for f in signals), "burst_unrelated_scope")
        require(not feed.changes(second["server_id"], since), "burst_unrelated_scope")
    await probe.snapshot(first, expected=[first["channel_id"]])
    probe.passed("burst", messages=8, platform_get_bounds="pending")


async def logout_case(probe, feeds):
    """Revoke session A with real Users and keep session B independently usable."""
    probe.case = "logout"
    await probe.http("a", "DELETE", "/api/v1/users/sessions/current",
                     {"refresh_token": probe.state["sessions"]["a"]["refresh_token"]}, (204,))
    async with asyncio.timeout(12):
        while not feeds[0].closed:
            await asyncio.sleep(0.025)
    await probe.http("a", "GET", "/api/v1/servers", expected=(401,))
    token = probe.state["sessions"]["a"]["access_token"]
    try:
        socket = await connect(os.environ.get("TEST_GATEWAY_WEBSOCKET_URL", "ws://gateway:8000/ws"),
            additional_headers={"Authorization": "Bearer " + token}, open_timeout=4)
    except Exception as failure:
        response = getattr(failure, "response", None)
        require(response is not None and response.status_code == 401, "revoked_handshake_status")
    else:
        await socket.close()
        raise Failure("revoked_handshake_accepted")
    await probe.snapshot(probe.state["scopes"][0], actor="b")
    require(not feeds[1].closed, "unrelated_session_revoked")
    probe.passed("logout")


async def run(probe):
    """Run one long observer while the launcher services numbered fault requests."""
    probe.state = load("state.json")
    require(probe.state["version"] == 1 and not (ROOT / "run-started.json").exists(), "run_state")
    private_write("run-started.json", {"status": "running", "version": 1})
    capture = await Capture().open()
    feeds = []
    try:
        feeds = await start_feeds(probe)
        await basic_cases(probe, feeds, capture)
        await race_case(probe, feeds)
        await partial_case(probe, feeds)
        await duplicate_case(probe, feeds, capture)
        await outage_cases(probe, feeds, capture)
        await isolation_cases(probe, feeds, capture)
        await bounds_cases(probe, feeds)
        await logout_case(probe, feeds)
        require({r["case"] for r in probe.results} == set(CASES), "missing_case")
        require(capture.error is None, "broker_capture")
        require(not probe.background_failed, "background_boundary")
        private_write("result.json", {"version": 1, "status": "passed", "cases": probe.results,
            "platform_evidence": "pending", "control_latencies": probe.latencies,
            "driver_unread_gets": [probe.http_counts[f"/api/v1/notifications/servers/{s['server_id']}/unread"]
                                   for s in probe.state["scopes"]],
            "driver_peak_by_scope": [probe.peak[f"/api/v1/notifications/servers/{s['server_id']}/unread"]
                                     for s in probe.state["scopes"]]})
    finally:
        for feed in feeds:
            await feed.close()
        await capture.close()


async def main(command, scope_index):
    """Translate failures once without traceback, HTTP body, URL or credential output."""
    os.umask(0o077)
    # Libraries must not print connection URLs or exception contexts containing
    # credentials. An unhandled background failure still invalidates the assertion.
    logging.disable(logging.CRITICAL)
    probe = Probe(preparing=command == "prepare")
    asyncio.get_running_loop().set_exception_handler(
        lambda _loop, _context: setattr(probe, "background_failed", True))
    try:
        async with asyncio.timeout(180 if command == "prepare" else 900):
            if command == "prepare":
                await probe.prepare()
            elif command == "run":
                await run(probe)
            elif command == "assert":
                result = load("result.json")
                require(result.get("status") == "passed" and result.get("version") == 1, "incomplete_run")
                require({r["case"] for r in result["cases"] if r["status"] == "passed"} == set(CASES),
                        "missing_case")
                print(json.dumps({"status": "passed", "case": "all", "cases": len(CASES),
                                  "platform_evidence": "pending"}), flush=True)
            else:
                probe.state = load("state.json")
                scope = probe.state["scopes"][scope_index]
                if command == "activity":
                    message = await probe.message(scope)
                    private_write("activity.json", message)
                elif command == "read":
                    await probe.read(scope, load("activity.json"))
                elif command == "mark-all":
                    await probe.http("a", "POST", "/api/v1/notifications/read-all", expected=(204,))
                print(json.dumps({"status": "done", "case": command}), flush=True)
    except Failure as failure:
        print(json.dumps({"status": "failed", "case": probe.case, "code": str(failure)}), flush=True)
        return 1
    except TimeoutError:
        print(json.dumps({"status": "failed", "case": probe.case, "code": "deadline"}), flush=True)
        return 1
    except Exception:
        print(json.dumps({"status": "failed", "case": probe.case, "code": "probe_boundary"}), flush=True)
        return 1
    finally:
        await probe.client.aclose()
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="DIS-273 isolated real-stack assertion")
    parser.add_argument("command", choices=("prepare", "run", "assert", "activity", "read", "mark-all"))
    parser.add_argument("--scope", choices=(0, 1), type=int, default=0)
    arguments = parser.parse_args()
    raise SystemExit(asyncio.run(main(arguments.command, arguments.scope)))
