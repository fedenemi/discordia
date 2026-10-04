"""Verify reactivation through real Gateway using fixture-only suspension.

DIS-237 is not required: the runner changes account state directly inside its
disposable database and intentionally leaves sessions for reactivation to revoke.
Credentials remain in private temporary state and are never printed.
"""

import json
import sys
from pathlib import Path
from uuid import uuid4

from admin_users_probe import MEMBER, STAFF, STATE, login, request

PATH = f"/api/v1/users/admin/{MEMBER}/reactivations"
PROFILE = "/api/v1/users/me/profile"
OLD_SESSION = Path("/test-state/reactivation.json")


def capture():
    """Keep a real pre-suspension session and prove member/forged identity denial."""
    member = login("beta-member@example.test")
    forged = {"X-Discordia-User-Id": STAFF, "X-Discordia-Is-Staff": "true"}
    assert request("POST", PATH, token=member["access_token"], extra_headers=forged)[0] == 403
    assert request("POST", PATH)[0] == 401
    assert request("POST", PATH, extra_headers=forged, origin="http://users:8000")[0] == 401
    assert request("GET", PROFILE, token=member["access_token"])[0] == 200
    OLD_SESSION.write_text(json.dumps(member))
    OLD_SESSION.chmod(0o600)


def verify():
    """Restore login/profile while rejecting both old access and refresh credentials."""
    staff = json.loads(STATE.read_text())["access_token"]
    old = json.loads(OLD_SESSION.read_text())
    assert request("GET", PROFILE, token=old["access_token"])[0] == 401
    payload = {
        "email": "beta-member@example.test",
        "password": "administrative-test-only-password",
        "refresh_token_delivery": "body",
    }
    assert request("POST", "/api/v1/users/sessions", payload)[0] == 401
    for _ in range(2):
        status, body, headers = request("POST", PATH, token=staff)
        assert status == 204 and body is None and headers["Cache-Control"] == "no-store"
    assert request("GET", PROFILE, token=old["access_token"])[0] == 401
    assert (
        request(
            "POST",
            "/api/v1/users/sessions/refresh",
            {"refresh_token": old["refresh_token"]},
        )[0]
        == 401
    )
    unknown = f"/api/v1/users/admin/{uuid4()}/reactivations"
    assert request("POST", unknown, token=staff)[0] == 404
    assert request("POST", "/api/v1/users/admin/invalid/reactivations", token=staff)[0] == 422
    fresh = login("beta-member@example.test")
    assert fresh["identity"]["session_id"] != old["identity"]["session_id"]
    assert request("GET", PROFILE, token=fresh["access_token"])[0] == 200
    assert request("POST", PATH, token=staff)[0] == 204
    assert request("GET", PROFILE, token=fresh["access_token"])[0] == 200
    assert (
        request(
            "POST",
            "/api/v1/users/sessions/refresh",
            {"refresh_token": fresh["refresh_token"]},
        )[0]
        == 200
    )


if __name__ == "__main__":
    {"capture": capture, "verify": verify}[sys.argv[1]]()
