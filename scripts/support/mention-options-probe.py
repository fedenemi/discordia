"""Assert selector discovery through real Users, Gateway and Servers providers.

Reuse the maintained role fixture's native sessions, scoped community and HTTP
reader. This probe stores only private test state under the runner's temporary
directory and never logs credentials or rejected response bodies.
"""

import json
import runpy
import sys
import urllib.parse
from pathlib import Path

fixture = runpy.run_path(str(Path(__file__).with_name("role-catalog-probe.py")))
request = fixture["request"]
servers_result = fixture["servers_result"]
STATE = fixture["STATE"]
OWNER = fixture["OWNER"]


def selector_path(state, **query):
    return (
        f"/api/v1/servers/{state['server_id']}/channels/{state['channel_id']}/mention-options?"
        + urllib.parse.urlencode(query)
    )


def read(state, actor="member", **query):
    return request("GET", selector_path(state, **query), token=state[actor])


def save(state):
    """Retain fixture-only cursors beside sessions in the runner's private directory."""
    STATE.write_text(json.dumps(state))


def verify():
    """Prove minimal discovery, pagination and real Gateway identity replacement."""
    state = json.loads(STATE.read_text())
    navigation = servers_result(
        request(
            "GET",
            f"/api/v1/servers/{state['server_id']}",
            token=state["owner"],
        ),
        200,
    )
    state["channel_id"] = next(c["id"] for c in navigation["channels"] if c["kind"] == "text")
    first = servers_result(read(state, kind="user", limit=1), 200)
    assert first["can_mention_everyone"] is False and len(first["options"]) == 1
    assert set(first["options"][0]) == {"kind", "target_id"}
    state["cursor"] = first["next_cursor"]
    assert state["cursor"], "Expected continuation"
    second = servers_result(read(state, kind="user", cursor=state["cursor"]), 200)
    assert len(second["options"]) == 1 and second["next_cursor"] is None
    assert first["options"][0] != second["options"][0]
    denied = {"options": [], "next_cursor": None, "can_mention_everyone": False}
    servers_result(read(state, kind="role"), 200, denied)
    forged = request(
        "GET",
        selector_path(state, kind="role"),
        token=state["member"],
        extra_headers={"X-Discordia-User-Id": OWNER, "X-Discordia-Is-Staff": "true"},
    )
    servers_result(forged, 200, denied)
    servers_result(
        read(state, actor="outsider", kind="user"), 404, {"detail": "Mention options unavailable"}
    )
    assert request("GET", selector_path(state, kind="user"))[0] == 401
    direct = request(
        "GET",
        selector_path(state, kind="user"),
        extra_headers={"X-Discordia-User-Id": OWNER},
        origin="http://servers:8000",
    )
    assert direct[0] == 401, "Direct identity forgery was accepted"
    servers_result(
        request(
            "GET",
            f"/api/v1/servers/{state['server_id']}/members",
            token=state["member"],
        ),
        403,
    )
    save(state)


def permitted(state):
    """A fresh server grant changes the selector, without changing session identity."""
    body = servers_result(read(state, kind="role"), 200)
    assert body["can_mention_everyone"] is True and len(body["options"]) == 1
    assert body["options"] == [
        {"kind": "role", "target_id": state["default_role_id"], "name": "Member"}
    ]


def muted(state):
    """Current moderation denies even a retained, previously authorized continuation."""
    servers_result(
        read(state, kind="user", cursor=state["cursor"]),
        404,
        {"detail": "Mention options unavailable"},
    )


def revoked(state):
    """Gateway revalidates the real session before another selector request."""
    result = request(
        "DELETE",
        "/api/v1/users/sessions/current",
        {
            "refresh_token": state["member_refresh"],
        },
        token=state["member"],
    )
    assert result[0] == 204, f"Logout failed with status {result[0]}"
    assert read(state, kind="user")[0] == 401, "Revoked session retained discovery"


if __name__ == "__main__":
    action = sys.argv[1]
    if action == "verify":
        verify()
    elif action in {"permitted", "muted", "revoked"}:
        globals()[action](json.loads(STATE.read_text()))
    else:
        raise ValueError("Unknown selector probe action")
