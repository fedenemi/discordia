"""Exercise strict settings transport without substituting HTTP authority tests."""

import asyncio
import json
from io import BytesIO
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from starlette.datastructures import FormData, UploadFile

from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.settings_router import _parse_settings
from app.modules.community.settings_schemas import ServerSettingsResponse
from tests.server_icon_fixtures import image_bytes


@pytest.fixture
def settings_client(settings):
    app = create_app(settings=settings)
    app.dependency_overrides[get_session] = lambda: AsyncMock()
    with TestClient(app) as client:
        yield client


@pytest.mark.parametrize(
    "body",
    [
        {},
        [],
        None,
        "text",
        {"settings_version": 1},
        {"settings_version": True},
        *[
            {"settings_version": v}
            for v in ["0", "01", "-1", "+1", "1.0", " 1", "1\n", "١", "9223372036854775808"]
        ],
        *[
            {"settings_version": "1", "name": v}
            for v in [
                None,
                1,
                True,
                "",
                "  ",
                "a" * 101,
                " " * 100 + "a",
                "a\x00",
                "a\nb",
                "a\tb",
                "a\rb",
                "a\u200bb",
            ]
        ],
        *[
            {"settings_version": "1", field: value}
            for field in ["icon_action", "banner_action"]
            for value in [None, "replace", "KEEP", ""]
        ],
        *[
            {"settings_version": "1", field: "ignored"}
            for field in ["icon_url", "banner_url", "actor_id", "icon", "banner", "unknown"]
        ],
    ],
)
def test_invalid_json_never_enters_settings_service(settings_client, body):
    with patch("app.modules.community.settings_router.save_settings") as save:
        response = settings_client.patch(
            f"/api/v1/servers/{uuid4()}/settings",
            content=json.dumps(body),
            headers={"Content-Type": "application/json", "X-Discordia-User-Id": str(uuid4())},
        )
    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid server settings request"}
    assert response.headers["Cache-Control"] == "no-store"
    save.assert_not_called()


@pytest.mark.parametrize(
    "content",
    [
        '{"settings_version":"1","settings_version":"2"}',
        '{"settings_version":"1","name":"A","name":"B"}',
        "{",
        b"\xff",
    ],
)
def test_duplicate_or_malformed_json_is_safe(settings_client, content):
    response = settings_client.patch(
        f"/api/v1/servers/{uuid4()}/settings",
        content=content,
        headers={"Content-Type": "application/json", "X-Discordia-User-Id": str(uuid4())},
    )
    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid server settings request"}
    assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize("multipart", [False, True])
@pytest.mark.parametrize("name", ["  Study Group  ", "\n\tStudy Group\t\n", "🦉" * 100, "A  B"])
async def test_name_and_lossless_revision_reach_service(settings_client, multipart, name):
    server, actor = uuid4(), uuid4()
    fields = {
        "settings_version": "9223372036854775807",
        "name": name,
        "icon_action": "keep",
        "banner_action": "keep",
    }
    arguments = (
        {"files": [(key, (None, value)) for key, value in fields.items()]}
        if multipart
        else {"json": fields}
    )
    result = ServerSettingsResponse(
        server_id=server,
        name=name.strip(),
        icon_url=None,
        banner_url=None,
        settings_version=fields["settings_version"],
    )
    with patch(
        "app.modules.community.settings_router.save_settings", new=AsyncMock(return_value=result)
    ) as save:
        response = settings_client.patch(
            f"/api/v1/servers/{server}/settings",
            headers={"X-Discordia-User-Id": str(actor)},
            **arguments,
        )
    assert response.status_code == 200
    assert response.json() == result.model_dump(mode="json")
    assert response.headers["Cache-Control"] == "no-store"
    assert save.call_args.args[1:3] == (actor, server)
    assert save.call_args.args[3].name == name.strip()


@pytest.mark.parametrize(
    "parts",
    [
        [("settings_version", (None, "1")), ("settings_version", (None, "2"))],
        [("settings_version", (None, "1")), ("unknown", (None, "x"))],
        [
            ("settings_version", (None, "1")),
            ("name", (None, "New")),
            ("banner_action", (None, "replace")),
        ],
        [("settings_version", (None, "1")), ("icon", ("test.png", b"image", "image/png"))],
        [("settings_version", (None, "1")), ("name", ("name.txt", b"New", "text/plain"))],
        [("settings_version", (None, "1")), ("name", (None, "x" * 1025))],
        [(str(i), (None, "x")) for i in range(5)],
    ],
)
def test_invalid_multipart_is_rejected_as_one_request(settings_client, parts):
    with patch("app.modules.community.settings_router.save_settings") as save:
        response = settings_client.patch(
            f"/api/v1/servers/{uuid4()}/settings",
            files=parts,
            headers={"X-Discordia-User-Id": str(uuid4())},
        )
    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid server settings request"}
    assert response.headers["Cache-Control"] == "no-store"
    save.assert_not_called()


@pytest.mark.parametrize("method", ["get", "patch"])
def test_settings_path_and_identity_errors_are_noncacheable(settings_client, method):
    headers = {"X-Discordia-User-Id": str(uuid4())}
    response = getattr(settings_client, method)("/api/v1/servers/invalid/settings", headers=headers)
    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid server settings request"}
    assert response.headers["Cache-Control"] == "no-store"
    response = getattr(settings_client, method)(
        f"/api/v1/servers/{uuid4()}/settings", headers={"X-Discordia-User-Id": "invalid"}
    )
    assert response.status_code == 401
    assert response.json() == {"detail": "Invalid user identity"}
    assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize(
    "media_type",
    ["text/plain", "application/x-www-form-urlencoded", "application/octet-stream", ""],
)
def test_unsupported_media_type(settings_client, media_type):
    response = settings_client.patch(
        f"/api/v1/servers/{uuid4()}/settings",
        content="x",
        headers={"X-Discordia-User-Id": str(uuid4()), "Content-Type": media_type},
    )
    assert response.status_code == 415
    assert response.json() == {"detail": "Expected a JSON or multipart settings request"}
    assert response.headers["Cache-Control"] == "no-store"


def test_read_has_no_body_or_query_surface(settings_client):
    for path, body in [
        (f"/api/v1/servers/{uuid4()}/settings?unknown=x", None),
        (f"/api/v1/servers/{uuid4()}/settings", b"{}"),
    ]:
        response = settings_client.request(
            "GET", path, content=body, headers={"X-Discordia-User-Id": str(uuid4())}
        )
        assert response.status_code == 422
        assert response.json() == {"detail": "Invalid server settings request"}
        assert response.headers["Cache-Control"] == "no-store"


async def test_form_resources_close_when_validation_rejects_a_file():
    upload = UploadFile(BytesIO(b"test"), filename="icon.png")
    form = FormData([("settings_version", "1"), ("icon", upload)])

    class FormContext:
        async def __aenter__(self):
            return form

        async def __aexit__(self, *args):
            await form.close()

    class Request:
        headers = {"content-type": "multipart/form-data; boundary=test"}

        def form(self, **kwargs):
            assert kwargs == {"max_files": 2, "max_fields": 4, "max_part_size": 1024}
            return FormContext()

    with pytest.raises(HTTPException) as error:
        await _parse_settings(Request())
    assert error.value.status_code == 422
    assert upload.file.closed


@pytest.mark.parametrize("multipart", [False, True])
@pytest.mark.parametrize("icon_action", ["keep", "remove"])
@pytest.mark.parametrize("banner_action", ["keep", "remove"])
def test_nonreplacement_operations_need_no_files(
    settings_client, multipart, icon_action, banner_action
):
    fields = {"settings_version": "1", "icon_action": icon_action, "banner_action": banner_action}
    result = ServerSettingsResponse(
        server_id=uuid4(), name="Name", icon_url=None, banner_url=None, settings_version="1"
    )
    arguments = (
        {"files": [(key, (None, value)) for key, value in fields.items()]}
        if multipart
        else {"json": fields}
    )
    with patch(
        "app.modules.community.settings_router.save_settings", new=AsyncMock(return_value=result)
    ) as save:
        response = settings_client.patch(
            f"/api/v1/servers/{result.server_id}/settings",
            headers={"X-Discordia-User-Id": str(uuid4())},
            **arguments,
        )
    assert response.status_code == 200
    assert save.call_args.args[3].icon_action == icon_action
    assert save.call_args.kwargs["icon"] is save.call_args.kwargs["banner"] is None


@pytest.mark.parametrize("failure", [False, True])
async def test_both_uploads_close_before_service_or_validation_failure(
    settings_client, monkeypatch, failure
):
    closed = []
    original = UploadFile.close

    async def close(upload):
        await original(upload)
        closed.append(upload.file.closed)

    monkeypatch.setattr(UploadFile, "close", close)
    result = ServerSettingsResponse(
        server_id=uuid4(), name="Name", icon_url=None, banner_url=None, settings_version="2"
    )

    async def save(*args, **kwargs):
        assert closed == [True, True]
        assert kwargs["icon"].content == image_bytes()
        assert kwargs["banner"].content == image_bytes(size=(1200, 400))
        return result

    with patch(
        "app.modules.community.settings_router.save_settings", new=AsyncMock(side_effect=save)
    ) as saving:
        response = settings_client.patch(
            f"/api/v1/servers/{result.server_id}/settings",
            headers={"X-Discordia-User-Id": str(uuid4())},
            data={"settings_version": "1", "icon_action": "replace", "banner_action": "replace"},
            files={
                "icon": ("icon.png", image_bytes(), "image/png"),
                "banner": (
                    "banner.png",
                    b"invalid" if failure else image_bytes(size=(1200, 400)),
                    "image/png",
                ),
            },
        )
    assert response.status_code == (422 if failure else 200)
    assert closed == [True, True]
    assert saving.await_count == (0 if failure else 1)


@pytest.mark.parametrize(
    "parts",
    [
        [("icon_action", (None, "replace")), ("icon", (None, "not a file"))],
        [
            ("icon_action", (None, "replace")),
            ("icon", ("i.png", image_bytes(), "image/png")),
            ("icon", ("j.png", image_bytes(), "image/png")),
        ],
        [("icon_action", (None, "remove")), ("icon", ("i.png", image_bytes(), "image/png"))],
        [
            ("banner_action", (None, "keep")),
            ("banner", ("b.png", image_bytes(size=(1200, 400)), "image/png")),
        ],
        [
            ("banner_action", (None, "replace")),
            ("banner", ("b.png", b"x" * (5 * 1024 * 1024 + 1), "image/png")),
        ],
        [("icon_action", ("action.txt", b"replace", "text/plain"))],
        [("icon_action", (None, "keep")), ("icon_action", (None, "remove"))],
        [("unknown", ("x.png", image_bytes(), "image/png"))],
        [("icon", (f"{i}.png", image_bytes(), "image/png")) for i in range(3)],
    ],
)
def test_invalid_media_matrix_never_reaches_service(settings_client, parts):
    with patch("app.modules.community.settings_router.save_settings") as save:
        response = settings_client.patch(
            f"/api/v1/servers/{uuid4()}/settings",
            headers={"X-Discordia-User-Id": str(uuid4())},
            files=[("settings_version", (None, "1")), *parts],
        )
    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid server settings request"}
    assert response.headers["Cache-Control"] == "no-store"
    save.assert_not_called()


@pytest.mark.parametrize("cancel", [False, True])
async def test_unknown_size_upload_uses_bounded_read_and_closes_on_cancel(cancel):
    started = asyncio.Event()
    upload = UploadFile(BytesIO(image_bytes()), filename="icon.png", headers=None)
    upload.headers = {"content-type": "image/png"}
    form = FormData([("settings_version", "1"), ("icon_action", "replace"), ("icon", upload)])

    async def read(limit):
        assert limit == 5 * 1024 * 1024 + 1
        started.set()
        if cancel:
            await asyncio.Event().wait()
        return image_bytes()

    upload.read = read

    class FormContext:
        async def __aenter__(self):
            return form

        async def __aexit__(self, *args):
            await form.close()

    class Request:
        headers = {"content-type": "multipart/form-data; boundary=test"}

        def form(self, **kwargs):
            return FormContext()

    task = asyncio.create_task(_parse_settings(Request()))
    await asyncio.wait_for(started.wait(), 1)
    if cancel:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    else:
        body, icon, banner = await task
        assert body.icon_action == "replace"
        assert icon.content == image_bytes()
        assert banner is None
    assert upload.file.closed


def test_openapi_distinguishes_json_operations_and_binary_multipart(settings_client):
    operation = settings_client.get("/openapi.json").json()["paths"][
        "/api/v1/servers/{server_id}/settings"
    ]["patch"]
    content = operation["requestBody"]["content"]
    assert content["application/json"]["schema"]["properties"]["icon_action"]["enum"] == [
        "keep",
        "remove",
    ]
    multipart = content["multipart/form-data"]["schema"]["properties"]
    assert multipart["banner"]["format"] == "binary"
    assert multipart["icon"]["format"] == "binary"
    assert "replace" in multipart["banner_action"]["enum"]
    assert "502" in operation["responses"] and "503" in operation["responses"]
