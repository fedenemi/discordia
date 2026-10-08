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


def test_websocket_voice_admission_leave_and_safe_validation_errors():
    app = create_app()
    manager = ConnectionManager(MemoryFanoutAdapter())
    verifier = AsyncMock()
    verifier.can_connect_voice.return_value = True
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
