"""Verify the wire boundary and Servers adapter, independent of media clients."""

from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.core.config import ServersSettings
from app.core.factory import create_app
from app.integrations.channel_access import (
    ChannelAccessAdmission,
    ChannelAccessUnavailable,
    DefaultChannelAccessVerifier,
    HttpServersChannelAccessVerifier,
)
from app.modules.messages.deps import get_message_service
from app.modules.realtime.adapter import MemoryFanoutAdapter
from app.modules.realtime.manager import ConnectionManager
from app.modules.realtime.voice import VoiceRooms
from app.modules.realtime.voice_schemas import VoiceCommand


def test_strict_signal_shapes_reject_identity_and_unbounded_negotiation():
    base = dict(
        type="voice_signal",
        request_id=str(uuid4()),
        participant_id=str(uuid4()),
        target_id=str(uuid4()),
        signal={"type": "offer", "sdp": "v=0"},
    )
    for update in [
        {"user_id": str(uuid4())},
        {"session_id": str(uuid4())},
        {"signal": {"type": "offer", "sdp": "x" * 16385}},
        {"signal": {"type": "ice", "candidate": "x" * 4097}},
        {"signal": {"type": "ice", "candidate": "", "sdp_mline_index": -1}},
    ]:
        with pytest.raises(ValidationError):
            VoiceCommand.validate_python(base | update)
    for value in [
        {"type": "offer", "sdp": "v=0"},
        {"type": "answer", "sdp": "v=0"},
        {"type": "ice", "candidate": "", "sdp_mid": "0", "sdp_mline_index": 0},
    ]:
        assert VoiceCommand.validate_python(base | {"signal": value}).signal.type == value["type"]


@pytest.mark.parametrize(
    "status,body,allowed",
    [
        (200, {"allowed": True, "text_channel": False}, True),
        (200, {"allowed": True, "text_channel": True}, False),
        (200, {"allowed": True}, False),
        (404, {"allowed": False}, False),
        (503, {}, False),
    ],
)
async def test_voice_adapter_requires_explicit_voice_decision(status, body, allowed):
    user, server, channel = uuid4(), uuid4(), uuid4()

    async def handle(request):
        import json

        assert json.loads(request.content) == {
            "user_id": str(user),
            "channel_id": str(channel),
            "server_id": str(server),
            "permission": "connect_voice",
        }
        assert request.headers["X-Service-Authorization"] == "isolated-test"
        return httpx.Response(status, json=body | {"server_id": str(server)})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
        verifier = HttpServersChannelAccessVerifier(
            ServersSettings(base_url="http://servers.test", service_credential="isolated-test"),
            client=client,
        )
        assert await verifier.can_connect_voice(user, channel, server) is allowed
    assert await DefaultChannelAccessVerifier().can_connect_voice(user, channel, server) is False


@pytest.mark.parametrize(
    "status,body,allowed",
    [
        (200, {"allowed": True, "text_channel": False}, True),
        (200, {"allowed": True, "text_channel": True}, False),
        (
            200,
            {"allowed": True, "server_id": str(uuid4()), "text_channel": False},
            False,
        ),
        (200, {"allowed": True}, False),
        (403, {"allowed": False}, False),
        (404, {"allowed": False}, False),
    ],
)
async def test_speak_adapter_requires_current_matching_voice_decision(status, body, allowed):
    """A mute decision is fail-closed and cannot be borrowed from another channel kind."""
    import json

    user, server, channel = uuid4(), uuid4(), uuid4()

    async def handle(request):
        assert json.loads(request.content) == {
            "user_id": str(user),
            "channel_id": str(channel),
            "server_id": str(server),
            "permission": "speak",
        }
        assert request.headers["X-Service-Authorization"] == "isolated-test"
        response_body = dict(body)
        response_body.setdefault("server_id", str(server))
        return httpx.Response(status, json=response_body)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
        verifier = HttpServersChannelAccessVerifier(
            ServersSettings(base_url="http://servers.test", service_credential="isolated-test"),
            client=client,
        )
        assert await verifier.can_speak(user, channel, server) is allowed
    assert await DefaultChannelAccessVerifier().can_speak(user, channel, server) is False


@pytest.mark.parametrize("method", ["can_speak", "resolve_voice_admission"])
@pytest.mark.parametrize(
    "respond",
    [
        lambda: httpx.ReadTimeout("Servers timed out"),
        lambda: httpx.Response(503, json={}),
        lambda: httpx.Response(200, content=b"not-json"),
        lambda: httpx.Response(200, json={"allowed": "yes"}),
    ],
)
async def test_voice_adapters_report_outage_instead_of_denial(method, respond):
    """Timeouts, 5xx and malformed bodies raise; neither grants nor looks like a revocation.

    A denial would evict or force-mute a participant who is still authorized.
    """
    user, server, channel = uuid4(), uuid4(), uuid4()

    async def handle(_request):
        outcome = respond()
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
        verifier = HttpServersChannelAccessVerifier(
            ServersSettings(
                base_url="http://servers.test",
                service_credential="isolated-test",
            ),
            client=client,
        )
        with pytest.raises(ChannelAccessUnavailable):
            await getattr(verifier, method)(user, channel, server)


@pytest.mark.parametrize(
    "status,body,allowed",
    [
        (200, {"allowed": True, "text_channel": False}, True),
        (200, {"allowed": True, "text_channel": True}, False),
        (200, {"allowed": True}, False),
        (404, {"allowed": False}, False),
        (503, {}, False),
    ],
)
async def test_observer_adapter_uses_visibility_and_requires_voice_kind(status, body, allowed):
    import json

    user, server, channel = uuid4(), uuid4(), uuid4()

    async def handle(request):
        assert json.loads(request.content) == {
            "user_id": str(user),
            "channel_id": str(channel),
            "server_id": str(server),
            "permission": "view_channels",
        }
        return httpx.Response(status, json=body | {"server_id": str(server)})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
        verifier = HttpServersChannelAccessVerifier(
            ServersSettings(base_url="http://servers.test", service_credential="isolated-test"),
            client=client,
        )
        assert await verifier.can_observe_voice(user, channel, server) is allowed
    assert await DefaultChannelAccessVerifier().can_observe_voice(user, channel, server) is False


def test_observer_frames_cannot_declare_presence_or_identity():
    base = {
        "type": "voice_watch",
        "request_id": str(uuid4()),
        "server_id": str(uuid4()),
        "channel_id": str(uuid4()),
    }
    for kind in ["voice_watch", "voice_unwatch"]:
        assert VoiceCommand.validate_python(base | {"type": kind}).type == kind
        for field in ["participants", "user_id", "session_id", "signal"]:
            with pytest.raises(ValidationError):
                VoiceCommand.validate_python(base | {"type": kind, field: []})


def test_websocket_watch_and_unwatch_are_independent_of_join():
    app = create_app()
    manager = ConnectionManager(MemoryFanoutAdapter())
    verifier = AsyncMock()
    verifier.can_observe_voice.return_value = True
    verifier.can_connect_voice.return_value = False
    manager.voice = VoiceRooms(MemoryFanoutAdapter(), verifier, manager)
    app.state.connection_manager = manager
    app.dependency_overrides[get_message_service] = lambda: AsyncMock()
    headers = {"X-Discordia-User-Id": str(uuid4()), "X-Discordia-Session-Id": str(uuid4())}
    base = {"request_id": str(uuid4()), "server_id": str(uuid4()), "channel_id": str(uuid4())}
    with TestClient(app).websocket_connect("/ws", headers=headers) as socket:
        assert socket.receive_json()["type"] == "connected"
        socket.send_json(base | {"type": "voice_watch"})
        event = socket.receive_json()
        assert event["type"] == "voice_presence" and event["participants"] == []
        assert not manager.voice.participants
        socket.send_json(base | {"type": "voice_unwatch"})
        assert socket.receive_json()["type"] == "voice_unwatched"
    verifier.can_connect_voice.assert_not_awaited()


def test_websocket_voice_admission_leave_and_safe_validation_errors():
    app = create_app()
    manager = ConnectionManager(MemoryFanoutAdapter())
    verifier = AsyncMock()
    verifier.can_connect_voice.return_value = True
    verifier.can_speak.return_value = True
    verifier.resolve_voice_admission.return_value = ChannelAccessAdmission(
        server_id=None,
        access_version=None,
    )
    manager.voice = VoiceRooms(MemoryFanoutAdapter(), verifier, manager)
    app.state.connection_manager = manager
    app.dependency_overrides[get_message_service] = lambda: AsyncMock()
    headers = {"X-Discordia-User-Id": str(uuid4()), "X-Discordia-Session-Id": str(uuid4())}
    client = TestClient(app)
    with client.websocket_connect("/ws", headers=headers) as socket:
        assert socket.receive_json() == {"type": "connected"}
        request = str(uuid4())
        socket.send_json(
            {
                "type": "voice_join",
                "request_id": request,
                "server_id": str(uuid4()),
                "channel_id": str(uuid4()),
            }
        )
        joined = socket.receive_json()
        assert joined["type"] == "voice_joined" and joined["request_id"] == request
        assert socket.receive_json()["type"] == "voice_participants"
        assert joined["participant"]["muted"] is False
        socket.send_json(
            {
                "type": "voice_set_microphone",
                "request_id": request,
                "participant_id": joined["participant"]["participant_id"],
                "muted": True,
            }
        )
        ack = socket.receive_json()
        assert ack["type"] == "voice_microphone_set" and ack["request_id"] == request
        assert ack["participant"]["muted"] is True
        assert socket.receive_json()["participants"][0]["muted"] is True
        socket.send_json({"type": "voice_signal", "signal": {"sdp": "do-not-echo"}})
        error = socket.receive_json()
        assert error["code"] == "invalid_voice_command" and "do-not-echo" not in str(error)
        participant_id = joined["participant"]["participant_id"]
        socket.send_json(
            {"type": "voice_leave", "request_id": request, "participant_id": participant_id}
        )
        assert socket.receive_json() == {
            "type": "voice_left",
            "request_id": request,
            "participant_id": participant_id,
            "reason": "left",
        }
    client.close()
    assert not manager.voice.participants


@pytest.mark.parametrize("value", ["true", "false", 1, 0, None, [], {}])
def test_microphone_state_requires_json_boolean(value):
    base = dict(type="voice_set_microphone", request_id=str(uuid4()), participant_id=str(uuid4()))
    with pytest.raises(ValidationError):
        VoiceCommand.validate_python(base | {"muted": value})
    with pytest.raises(ValidationError):
        VoiceCommand.validate_python(
            dict(
                type="voice_join",
                request_id=str(uuid4()),
                server_id=str(uuid4()),
                channel_id=str(uuid4()),
                muted=value,
            )
        )


def test_microphone_command_rejects_client_identity_and_requires_state():
    base = dict(type="voice_set_microphone", request_id=str(uuid4()), participant_id=str(uuid4()))
    with pytest.raises(ValidationError):
        VoiceCommand.validate_python(base)
    for field in ["user_id", "session_id", "target_id", "channel_id"]:
        with pytest.raises(ValidationError):
            VoiceCommand.validate_python(base | {"muted": True, field: str(uuid4())})
