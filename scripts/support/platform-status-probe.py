"""Assert the real Gateway/session/incident flow without printing credentials."""

import concurrent.futures
import json
import subprocess
import sys
import urllib.error
import urllib.request
from uuid import uuid4


def request(base, method, path, expected, token=None, body=None, extra=None):
    headers = {"Content-Type": "application/json", **(extra or {})}
    if token:
        headers["Authorization"] = "Bearer " + token
    data = json.dumps(body).encode() if body is not None else None
    try:
        response = urllib.request.urlopen(urllib.request.Request(base + path, data, headers, method=method), timeout=15)
    except urllib.error.HTTPError as error:
        response = error
    assert response.status == expected, f"{method} {path}: expected {expected}, received {response.status}"
    raw = response.read()
    return json.loads(raw) if raw else None


def promote(compose, user_id):
    from uuid import UUID
    user_id = str(UUID(user_id))
    subprocess.run([*compose, "exec", "-T", "users-db-test", "sh", "-c",
        'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -c "$1"', "sh",
        f"UPDATE users SET is_staff=true WHERE id='{user_id}'"], check=True, capture_output=True)


def main():
    base, project, env_file, compose_file, override = sys.argv[1:]
    compose = ["docker", "compose", "-p", project, "--env-file", env_file, "-f", compose_file, "-f", override]
    accounts = []
    for name in ("staff", "member"):
        accounts.append(request(base, "POST", "/api/v1/users", 201, body={
            "email": f"{name}@example.com", "display_name": name.title(), "password": "Platform test password 91",
            "refresh_token_delivery": "body",
        }))
    staff, member = accounts
    promote(compose, staff["identity"]["user_id"])
    path = "/api/v1/platform-status"
    request(base, "GET", path, 401)
    assert request(base, "GET", path, 200, member["access_token"])["status"] == "operational"
    command = dict(id=str(uuid4()), title="Messaging delays", description="We are investigating delays.", kind="degraded", services=["communications"])
    request(base, "POST", path + "/incidents", 403, member["access_token"], command, {"X-Discordia-Is-Staff": "true", "X-Discordia-User-Id": staff["identity"]["user_id"]})
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(lambda _: request(base, "POST", path + "/incidents", 201, staff["access_token"], command), range(3)))
    assert len({result["created_at"] for result in results}) == 1
    snapshot = request(base, "GET", path, 200, member["access_token"])
    assert snapshot["status"] == "degraded" and snapshot["active_count"] == 1
    request(base, "POST", path + "/incidents", 409, staff["access_token"], {**command, "title": "Different"})
    resolution = path + f"/incidents/{command['id']}/resolution"
    request(base, "POST", resolution, 403, member["access_token"])
    first = request(base, "POST", resolution, 200, staff["access_token"])
    assert request(base, "POST", resolution, 200, staff["access_token"])["resolved_at"] == first["resolved_at"]
    assert request(base, "GET", path, 200, member["access_token"])["status"] == "operational"
    assert request(base, "POST", path + "/incidents", 201, staff["access_token"], command)["resolved_at"] is not None
    request(base, "DELETE", "/api/v1/users/sessions/current", 204, body={"refresh_token": member["refresh_token"]})
    request(base, "GET", path, 401, member["access_token"])
    print("PASS: authenticated reads, forged staff rejection, concurrent publication, conflict, resolution, retry and logout")


if __name__ == "__main__":
    main()
