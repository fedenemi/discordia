"""Verify transfer transport, Gateway identity and non-cacheable lifecycle errors."""

from dataclasses import replace
from datetime import UTC, datetime
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from app.core.factory import create_app
from app.db.session import get_session
from app.modules.community.ownership_transfers import (
    OwnershipTransferAlreadyResolvedError,
    OwnershipTransferDetails,
    OwnershipTransferNotActionableError,
    OwnershipTransferNotFoundError,
    OwnershipTransferPendingConflictError,
    OwnershipTransferPermissionDeniedError,
    OwnershipTransferSelfTargetError,
    OwnershipTransferTargetError,
    OwnershipTransferUnavailableError,
)

NOW = datetime.now(UTC)
TRANSFER = OwnershipTransferDetails(
    id=uuid4(),
    server_id=uuid4(),
    from_user_id=uuid4(),
    to_user_id=uuid4(),
    target_membership_id=uuid4(),
    status="pending",
    created_at=NOW,
    resolved_at=None,
)
BASE = f"/api/v1/servers/{TRANSFER.server_id}/ownership-transfers"
IDENTITY = {"X-Discordia-User-Id": str(TRANSFER.from_user_id)}


@pytest_asyncio.fixture
async def client():
    app = create_app()

    async def session():
        yield AsyncMock()

    app.dependency_overrides[get_session] = session
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as value:
        yield value


@pytest.mark.parametrize("created,status", [(True, 201), (False, 200)])
async def test_proposal_uses_gateway_actor_and_distinguishes_creation_from_replay(
    client,
    created,
    status,
) -> None:
    with patch(
        "app.modules.community.ownership_transfers.OwnershipTransferService.propose",
        new_callable=AsyncMock,
        return_value=(TRANSFER, created),
    ) as propose:
        response = await client.post(
            BASE,
            headers=IDENTITY,
            json={"target_membership_id": str(TRANSFER.target_membership_id)},
        )

    assert response.status_code == status
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json() == {
        "id": str(TRANSFER.id),
        "server_id": str(TRANSFER.server_id),
        "from_user_id": str(TRANSFER.from_user_id),
        "to_user_id": str(TRANSFER.to_user_id),
        "target_membership_id": str(TRANSFER.target_membership_id),
        "status": "pending",
        "created_at": TRANSFER.created_at.isoformat().replace("+00:00", "Z"),
        "resolved_at": None,
    }
    propose.assert_awaited_once_with(
        TRANSFER.server_id, TRANSFER.from_user_id, TRANSFER.target_membership_id
    )


@pytest.mark.parametrize(
    "error,status,detail",
    [
        (OwnershipTransferPermissionDeniedError(), 403, "Current owner required"),
        (OwnershipTransferUnavailableError(), 404, "Server not found"),
        (OwnershipTransferTargetError(), 404, "Member not found"),
        (
            OwnershipTransferPendingConflictError(),
            409,
            "Ownership transfer already pending",
        ),
    ],
)
async def test_proposal_maps_stable_domain_failures(client, error, status, detail) -> None:
    with patch(
        "app.modules.community.ownership_transfers.OwnershipTransferService.propose",
        new_callable=AsyncMock,
        side_effect=error,
    ):
        response = await client.post(
            BASE,
            headers=IDENTITY,
            json={"target_membership_id": str(TRANSFER.target_membership_id)},
        )

    assert response.status_code == status
    assert response.json() == {"detail": detail}
    assert response.headers["Cache-Control"] == "no-store"


async def test_self_transfer_is_a_validation_domain_error(client) -> None:
    with patch(
        "app.modules.community.ownership_transfers.OwnershipTransferService.propose",
        new_callable=AsyncMock,
        side_effect=OwnershipTransferSelfTargetError(),
    ):
        response = await client.post(
            BASE,
            headers=IDENTITY,
            json={"target_membership_id": str(TRANSFER.target_membership_id)},
        )

    assert response.status_code == 422
    assert response.json() == {"detail": "Ownership transfer target must differ from owner"}
    assert response.headers["Cache-Control"] == "no-store"


async def test_pending_read_is_visible_through_the_actor_from_gateway(client) -> None:
    with patch(
        "app.modules.community.ownership_transfers.OwnershipTransferService.pending",
        new_callable=AsyncMock,
        return_value=TRANSFER,
    ) as pending:
        response = await client.get(f"{BASE}/pending", headers=IDENTITY)

    assert response.status_code == 200
    assert response.json()["id"] == str(TRANSFER.id)
    assert response.headers["Cache-Control"] == "no-store"
    pending.assert_awaited_once_with(TRANSFER.server_id, TRANSFER.from_user_id)


@pytest.mark.parametrize("operation", ["pending", "resolve"])
async def test_hidden_or_missing_transfer_has_one_non_discoverable_error(client, operation) -> None:
    target = f"app.modules.community.ownership_transfers.OwnershipTransferService.{operation}"
    with patch(target, new_callable=AsyncMock, side_effect=OwnershipTransferNotFoundError()):
        if operation == "pending":
            response = await client.get(f"{BASE}/pending", headers=IDENTITY)
        else:
            response = await client.put(
                f"{BASE}/{TRANSFER.id}", headers=IDENTITY, json={"decision": "accepted"}
            )

    assert response.status_code == 404
    assert response.json() == {"detail": "Ownership transfer not found"}
    assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize("decision", ["accepted", "rejected"])
async def test_resolution_transports_only_the_target_decision(client, decision) -> None:
    resolved = replace(TRANSFER, status=decision, resolved_at=NOW)
    target_identity = {"X-Discordia-User-Id": str(TRANSFER.to_user_id)}
    with patch(
        "app.modules.community.ownership_transfers.OwnershipTransferService.resolve",
        new_callable=AsyncMock,
        return_value=resolved,
    ) as resolve:
        response = await client.put(
            f"{BASE}/{TRANSFER.id}", headers=target_identity, json={"decision": decision}
        )

    assert response.status_code == 200
    assert response.json()["status"] == decision
    assert response.headers["Cache-Control"] == "no-store"
    resolve.assert_awaited_once_with(TRANSFER.server_id, TRANSFER.to_user_id, TRANSFER.id, decision)


@pytest.mark.parametrize(
    "error,detail",
    [
        (OwnershipTransferNotActionableError(), "Ownership transfer no longer actionable"),
        (OwnershipTransferAlreadyResolvedError(), "Ownership transfer already resolved"),
    ],
)
async def test_resolution_conflicts_are_non_cacheable(client, error, detail) -> None:
    with patch(
        "app.modules.community.ownership_transfers.OwnershipTransferService.resolve",
        new_callable=AsyncMock,
        side_effect=error,
    ):
        response = await client.put(
            f"{BASE}/{TRANSFER.id}",
            headers={"X-Discordia-User-Id": str(TRANSFER.to_user_id)},
            json={"decision": "accepted"},
        )

    assert response.status_code == 409
    assert response.json() == {"detail": detail}
    assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize(
    "method,path,headers,body,status",
    [
        ("POST", BASE, IDENTITY, {}, 422),
        ("POST", BASE, IDENTITY, {"target_membership_id": "bad"}, 422),
        ("POST", BASE, {}, {"target_membership_id": str(uuid4())}, 422),
        ("GET", f"{BASE}/pending", {"X-Discordia-User-Id": "bad"}, None, 401),
        ("PUT", f"{BASE}/bad", IDENTITY, {"decision": "accepted"}, 422),
        ("PUT", f"{BASE}/{TRANSFER.id}", IDENTITY, {"decision": "cancelled"}, 422),
    ],
)
async def test_invalid_transport_never_enters_policy(client, method, path, headers, body, status):
    with (
        patch("app.modules.community.ownership_transfers.OwnershipTransferService.propose") as p,
        patch("app.modules.community.ownership_transfers.OwnershipTransferService.pending") as g,
        patch("app.modules.community.ownership_transfers.OwnershipTransferService.resolve") as r,
    ):
        response = await client.request(method, path, headers=headers, json=body)

    assert response.status_code == status
    assert response.headers["Cache-Control"] == "no-store"
    p.assert_not_called()
    g.assert_not_called()
    r.assert_not_called()


async def test_openapi_publishes_the_complete_transfer_contract(client) -> None:
    document = (await client.get("/openapi.json")).json()
    paths = document["paths"]
    assert {"200", "201", "403", "404", "409", "422"} <= set(
        paths["/api/v1/servers/{server_id}/ownership-transfers"]["post"]["responses"]
    )
    assert {"200", "404", "422"} <= set(
        paths["/api/v1/servers/{server_id}/ownership-transfers/pending"]["get"]["responses"]
    )
    assert {"200", "404", "409", "422"} <= set(
        paths["/api/v1/servers/{server_id}/ownership-transfers/{transfer_id}"]["put"]["responses"]
    )
    create = document["components"]["schemas"]["CreateOwnershipTransferRequest"]
    decision = document["components"]["schemas"]["ResolveOwnershipTransferRequest"]
    assert set(create["properties"]) == {"target_membership_id"}
    assert create["additionalProperties"] is False
    assert set(decision["properties"]) == {"decision"}
    assert decision["additionalProperties"] is False
