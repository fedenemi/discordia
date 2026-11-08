"""Assert private calls through real Users, Gateway and two Communications processes.

The controller verifies personal bindings and interrupts only this disposable
stack's broker. Output contains fixed case names, never tokens or negotiation.
Synthetic SDP/ICE proves routing; audible WebRTC remains client acceptance.
"""

import asyncio
import json
from contextlib import AsyncExitStack
from uuid import uuid4

import httpx
from direct_flow_probe import BASE, STATE, barrier, open_socket, register, request, send

stage = "bootstrap"


async def receive(socket, kind, predicate=lambda _: True, timeout=20):
    async with asyncio.timeout(timeout):
        while True:
            frame = json.loads(await socket.recv())
            if frame["type"] == kind and predicate(frame):
                return frame


async def ready(stack, account):
    socket = await open_socket(stack, account)
    await receive(socket, "call.ready.v1")
    return socket


async def command(socket, kind, **fields):
    request_id = str(uuid4())
    await socket.send(json.dumps({"type": f"call.{kind}.v1", "request_id": request_id, **fields}))
    async with asyncio.timeout(20):
        while True:
            frame = json.loads(await socket.recv())
            if frame.get("request_id") == request_id:
                assert frame["type"] in {"call.ack.v1", "call.signal_ack.v1", "call.error.v1"}
                return frame


async def state(socket, call_id, wanted, timeout=20):
    return await receive(
        socket,
        "call.state.v1",
        lambda event: event["call"]["id"] == call_id and event["call"]["state"] == wanted,
        timeout,
    )


async def controller(name):
    (STATE / name).touch()
    async with asyncio.timeout(60):
        while not (STATE / (name + "-done")).exists():
            await asyncio.sleep(0.1)


async def verify():
    global stage
    async with httpx.AsyncClient(timeout=15) as client, AsyncExitStack() as stack:
        alice, bob, outsider = [await register(client) for _ in range(3)]
        alice_id, bob_id = alice["identity"]["user_id"], bob["identity"]["user_id"]
        (STATE / "user").write_text(bob_id)
        a, b, b2 = await ready(stack, alice), await ready(stack, bob), await ready(stack, bob)
        conversation = (await send(a, bob_id))["conversation_id"]
        await barrier()
        stage = "answer-race"
        started = await command(a, "start", conversation_id=conversation)
        call_id = started["call"]["id"]
        await asyncio.gather(state(b, call_id, "ringing"), state(b2, call_id, "ringing"))
        first, second = await asyncio.gather(
            command(b, "accept", call_id=call_id), command(b2, "accept", call_id=call_id)
        )
        assert sorted([first["type"], second["type"]]) == ["call.ack.v1", "call.error.v1"]
        winner, loser = (b, b2) if first["type"] == "call.ack.v1" else (b2, b)
        assert (second if winner is b else first)["code"] == "conflict"
        await state(a, call_id, "active")
        assert (await command(loser, "end", call_id=call_id))["code"] == "conflict"
        stage = "directed-negotiation"
        for source, target, signal in (
            (a, winner, {"type": "offer", "sdp": "v=0"}),
            (winner, a, {"type": "answer", "sdp": "v=0"}),
            (
                a,
                winner,
                {
                    "type": "ice",
                    "candidate": "candidate:test",
                    "sdp_mid": None,
                    "sdp_mline_index": None,
                },
            ),
        ):
            assert (await command(source, "signal", call_id=call_id, signal=signal))["type"] == (
                "call.signal_ack.v1"
            )
            delivered = await receive(target, "call.signal.v1")
            assert delivered["call_id"] == call_id and delivered["signal"] == signal
        stage = "outsider-and-hangup"
        foreign = await ready(stack, outsider)
        assert (await command(foreign, "sync", call_id=call_id))["code"] == "not_found"
        busy = await command(loser, "start", conversation_id=conversation)
        assert busy["code"] == "busy"
        ended = await command(a, "end", call_id=call_id)
        assert ended["call"]["reason"] == "hung_up"
        await asyncio.gather(state(b, call_id, "ended"), state(b2, call_id, "ended"))
        assert (await command(a, "end", call_id=call_id))["call"] == ended["call"]
        stage = "reject"
        call_id = (await command(a, "start", conversation_id=conversation))["call"]["id"]
        await state(b, call_id, "ringing")
        assert (await command(b, "reject", call_id=call_id))["call"]["reason"] == "rejected"
        await state(a, call_id, "ended")
        stage = "offline-no-answer"
        await b.close()
        await b2.close()
        call_id = (await command(a, "start", conversation_id=conversation))["call"]["id"]
        no_answer = await state(a, call_id, "ended", timeout=40)
        assert no_answer["call"]["reason"] == "no_answer"
        stage = "contact-block"
        await request(client, "PUT", "/api/v1/users/me/blocks/" + alice_id, bob, expected=204)
        assert (await command(a, "start", conversation_id=conversation))["code"] == "not_found"
        await request(client, "DELETE", "/api/v1/users/me/blocks/" + alice_id, bob, expected=204)
        b = await ready(stack, bob)
        call_id = (await command(a, "start", conversation_id=conversation))["call"]["id"]
        await state(b, call_id, "ringing")
        await command(b, "accept", call_id=call_id)
        await state(a, call_id, "active")
        stage = "broker-interruption"
        await controller("interrupt-broker")
        async with asyncio.timeout(30):
            await asyncio.gather(a.wait_closed(), b.wait_closed())
        assert a.close_code == b.close_code == 1013
        await controller("recover-broker")
        stage = "fresh-admission-after-broker-recovery"
        a, b = await ready(stack, alice), await ready(stack, bob)
        # The old call is terminal; new admission never replays its negotiation.
        recovered = await command(a, "sync", call_id=call_id)
        assert recovered["call"]["state"] == "ended"
        call_id = (await command(a, "start", conversation_id=conversation))["call"]["id"]
        await state(b, call_id, "ringing")
        await command(b, "accept", call_id=call_id)
        stage = "logout"
        await request(
            client,
            "DELETE",
            "/api/v1/users/sessions/current",
            alice,
            {"refresh_token": alice["refresh_token"]},
            expected=204,
        )
        async with asyncio.timeout(15):
            await a.wait_closed()
        assert a.close_code == 1008
        assert (await state(b, call_id, "ended"))["call"]["reason"] == "disconnected"
        assert (await command(b, "sync", call_id=call_id))["call"]["state"] == "ended"
        assert (await send(b, alice_id))["conversation_id"] == conversation
        assert BASE == "http://gateway:8000"
        print(
            "Private-call runtime passed: two-instance ringing, answer race, directed signals, "
            "isolation, busy, hangup, reject, offline timeout, blocks, "
            "broker loss/recovery, logout."
        )


if __name__ == "__main__":
    try:
        asyncio.run(verify())
    except Exception:
        print(f"Private-call runtime failure at {stage}", flush=True)
        raise SystemExit(1) from None
