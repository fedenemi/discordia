"""Exercise DIS-373 through real Gateway and owner services.

Run inside the disposable Users container. Private sessions and fixture identifiers
remain in the runner-owned state directory and are removed with the Compose project.
No response body, token, report reason or message content is printed.
"""

from __future__ import annotations

import asyncio
import json
import sys
from datetime import datetime
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen
from uuid import uuid4

import websockets


GATEWAY = "http://gateway:8000"
WEBSOCKET = "ws://gateway:8000/ws"
STATE = Path("/test-state/moderation-reports.json")
PASSWORD = "DIS-373 disposable acceptance password"
MESSAGE_CONTENT = "PRIVATE-DIS373-CONTENT-MUST-NOT-ENTER-LOGS"
REASON_PREFIX = "PRIVATE-DIS373-REASON-MUST-NOT-ENTER-LOGS"


def auth(account: dict | None) -> dict[str, str]:
    if account is None:
        return {}
    return {"Authorization": "Bearer " + account["access_token"]}


def exchange(
    method: str,
    path: str,
    account: dict | None = None,
    body: object | None = None,
) -> tuple[int, dict | list | None, dict[str, str]]:
    headers = auth(account)
    data = json.dumps(body).encode() if body is not None else None
    if data is not None:
        headers["Content-Type"] = "application/json"
    request = Request(GATEWAY + path, data=data, headers=headers, method=method)
    try:
        response = urlopen(request, timeout=12)
    except HTTPError as error:
        response = error
    with response:
        raw = response.read()
        payload = json.loads(raw) if raw else None
        response_headers = {key.lower(): value for key, value in response.headers.items()}
        return response.status, payload, response_headers


def request(
    method: str,
    path: str,
    account: dict | None = None,
    expected: int = 200,
    body: object | None = None,
) -> dict | list | None:
    status, payload, response_headers = exchange(method, path, account, body)
    assert status == expected, f"{method} {urlsplit(path).path}: {status}, expected {expected}"
    if "/moderation/reports" in urlsplit(path).path:
        assert response_headers.get("cache-control") == "no-store"
    return payload


def register(name: str) -> dict:
    return request(
        "POST",
        "/api/v1/users",
        expected=201,
        body={
            "email": f"dis-373-{name}@example.com",
            "password": PASSWORD,
            "display_name": f"DIS 373 {name.title()}",
            "refresh_token_delivery": "body",
        },
    )


def invitation(owner: dict, server_id: str, uses: int) -> str:
    created = request(
        "POST",
        f"/api/v1/servers/{server_id}/invitations",
        owner,
        201,
        {"max_uses": uses},
    )
    return parse_qs(urlsplit(created["invite_url"]).fragment)["token"][0]


def join(member: dict, token: str) -> dict:
    path = "/api/v1/servers/invitations/redeem"
    for _ in range(3):
        status, payload, _ = exchange("POST", path, member, {"token": token})
        if status in (200, 201):
            return payload
        if status not in (502, 504):
            break
    raise AssertionError(f"POST {path}: fixture redemption unavailable")


async def receive(socket, frame_type: str) -> dict:
    async with asyncio.timeout(12):
        while True:
            frame = json.loads(await socket.recv())
            assert frame["type"] != "error", "message fixture was rejected"
            if frame["type"] == frame_type:
                return frame


async def create_message(author: dict, server_id: str, channel_id: str) -> dict:
    async with websockets.connect(
        WEBSOCKET, additional_headers=auth(author), open_timeout=12
    ) as socket:
        await receive(socket, "connected")
        command = {
            "type": "send_message",
            "server_id": server_id,
            "channel_id": channel_id,
            "client_message_id": str(uuid4()),
            "content": MESSAGE_CONTENT,
        }
        await socket.send(json.dumps(command))
        acknowledgement = await receive(socket, "message_ack")
        return acknowledgement["message"]


def create_report(account: dict, server_id: str, command: dict, expected: int = 201):
    return request(
        "POST",
        f"/api/v1/servers/{server_id}/moderation/reports",
        account,
        expected,
        command,
    )


def message_command(channel_id: str, message_id: str, suffix: str) -> dict:
    return {
        "request_id": str(uuid4()),
        "target": {
            "type": "message",
            "channel_id": channel_id,
            "message_id": message_id,
        },
        "reason": f"{REASON_PREFIX}-{suffix}",
    }


def user_command(user_id: str, suffix: str) -> dict:
    return {
        "request_id": str(uuid4()),
        "target": {"type": "user", "user_id": user_id},
        "reason": f"{REASON_PREFIX}-{suffix}",
    }


def store(state: dict) -> None:
    temporary = STATE.with_suffix(".tmp")
    temporary.write_text(json.dumps(state), encoding="utf-8")
    temporary.replace(STATE)


def load() -> dict:
    return json.loads(STATE.read_text(encoding="utf-8"))


def assert_newest_first(reports: list[dict]) -> None:
    keys = [
        (datetime.fromisoformat(report["created_at"].replace("Z", "+00:00")), report["id"])
        for report in reports
    ]
    assert keys == sorted(keys, reverse=True)


async def setup() -> None:
    accounts = {
        name: register(name)
        for name in ("owner", "author", "reporter", "ordinary")
    }
    owner = accounts["owner"]
    created = request(
        "POST",
        "/api/v1/servers",
        owner,
        201,
        {"name": "DIS-373 moderation reports", "request_id": str(uuid4())},
    )
    server_id = created["server"]["id"]
    channel_id = next(
        channel["id"] for channel in created["channels"] if channel["kind"] == "text"
    )
    token = invitation(owner, server_id, 3)
    for name in ("author", "reporter", "ordinary"):
        join(accounts[name], token)
    messages = [
        await create_message(accounts["author"], server_id, channel_id)
        for _ in range(3)
    ]

    reports_path = f"/api/v1/servers/{server_id}/moderation/reports"
    request("GET", reports_path, accounts["ordinary"], 403)

    user = create_report(
        accounts["reporter"],
        server_id,
        user_command(accounts["ordinary"]["identity"]["user_id"], "user"),
    )
    first_command = message_command(channel_id, messages[0]["id"], "message")
    message = create_report(accounts["reporter"], server_id, first_command)
    replay = create_report(accounts["reporter"], server_id, first_command, 200)
    assert replay["id"] == message["id"]
    duplicate = {**first_command, "request_id": str(uuid4())}
    status, payload, _ = exchange(
        "POST", reports_path, accounts["reporter"], duplicate
    )
    assert status == 409 and payload == {"detail": "report_already_pending"}

    concurrent = [
        message_command(channel_id, messages[1]["id"], f"concurrent-{item}")
        for item in range(2)
    ]
    results = await asyncio.gather(
        *[
            asyncio.to_thread(
                exchange, "POST", reports_path, accounts["reporter"], command
            )
            for command in concurrent
        ]
    )
    assert sorted(result[0] for result in results) == [201, 409]
    winner = next(result[1] for result in results if result[0] == 201)
    loser = next(result[1] for result in results if result[0] == 409)
    assert loser == {"detail": "report_already_pending"}

    page = request("GET", reports_path, accounts["owner"])
    assert_newest_first(page["reports"])
    assert {report["id"] for report in page["reports"]} == {
        user["id"],
        message["id"],
        winner["id"],
    }
    store(
        {
            "accounts": accounts,
            "server_id": server_id,
            "server_name": created["server"]["name"],
            "channel_id": channel_id,
            "messages": messages,
            "reports": [user["id"], message["id"], winner["id"]],
            "recovery_request_id": str(uuid4()),
        }
    )


def provider_down() -> None:
    state = load()
    accounts = state["accounts"]
    command = {
        "request_id": state["recovery_request_id"],
        "target": {
            "type": "message",
            "channel_id": state["channel_id"],
            "message_id": state["messages"][2]["id"],
        },
        "reason": f"{REASON_PREFIX}-provider-recovery",
    }
    create_report(accounts["reporter"], state["server_id"], command, 503)
    independent = create_report(
        accounts["reporter"],
        state["server_id"],
        user_command(accounts["author"]["identity"]["user_id"], "provider-down-user"),
    )
    state["reports"].append(independent["id"])
    store(state)


def provider_recovered() -> None:
    state = load()
    command = {
        "request_id": state["recovery_request_id"],
        "target": {
            "type": "message",
            "channel_id": state["channel_id"],
            "message_id": state["messages"][2]["id"],
        },
        "reason": f"{REASON_PREFIX}-provider-recovery",
    }
    report = create_report(
        state["accounts"]["reporter"], state["server_id"], command
    )
    state["reports"].append(report["id"])
    store(state)


def restart_and_review() -> None:
    state = load()
    path = f"/api/v1/servers/{state['server_id']}/moderation/reports"
    page = request("GET", path, state["accounts"]["owner"])
    assert_newest_first(page["reports"])
    assert {report["id"] for report in page["reports"]} == set(state["reports"])
    first, second = state["reports"][:2]
    reviewed = request(
        "PATCH",
        path + f"/{first}",
        state["accounts"]["owner"],
        body={"status": "reviewed"},
    )
    dismissed = request(
        "PATCH",
        path + f"/{second}",
        state["accounts"]["owner"],
        body={"status": "dismissed"},
    )
    assert reviewed["status"] == "reviewed"
    assert dismissed["status"] == "dismissed"
    remaining = request("GET", path, state["accounts"]["owner"])["reports"]
    assert {report["id"] for report in remaining} == set(state["reports"][2:])


def delete_server() -> None:
    state = load()
    request(
        "POST",
        f"/api/v1/servers/{state['server_id']}/deletion",
        state["accounts"]["owner"],
        202,
        {"confirm_server_name": state["server_name"]},
    )
    request(
        "GET",
        f"/api/v1/servers/{state['server_id']}/moderation/reports",
        state["accounts"]["owner"],
        404,
    )


async def main() -> None:
    modes = {
        "setup": setup,
        "provider-down": provider_down,
        "provider-recovered": provider_recovered,
        "restart-and-review": restart_and_review,
        "delete-server": delete_server,
    }
    if len(sys.argv) != 2 or sys.argv[1] not in modes:
        raise SystemExit("expected one DIS-373 probe mode")
    operation = modes[sys.argv[1]]
    result = operation()
    if asyncio.iscoroutine(result):
        await result


if __name__ == "__main__":
    asyncio.run(main())
