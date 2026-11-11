"""Private-message policy, transport, directory and personal socket lifecycle tests."""

import asyncio
from datetime import UTC, datetime
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import httpx
import pytest
from fastapi import WebSocketDisconnect
from fastapi.testclient import TestClient
from pydantic import ValidationError
from pymongo.errors import OperationFailure

from app.core.config import InternalServiceIngressSettings, UsersSettings
from app.core.factory import create_app
from app.integrations.user_directory import HttpRecipientDirectory
from app.modules.messages.direct_repository import DirectRepository
from app.modules.messages.direct_router import get_direct_service
from app.modules.messages.direct_schemas import (
    DirectConversation,
    DirectDelete,
    DirectEdit,
    DirectEvent,
    DirectHistory,
    DirectMessage,
    DirectSend,
)
from app.modules.messages.direct_service import DirectError, DirectService
from app.modules.realtime.adapter import FanoutPublishError, MemoryFanoutAdapter
from app.modules.realtime.direct import DirectMessaging
from app.modules.realtime.manager import ConnectionManager


def message(**overrides):
    return DirectMessage(
        **{
            "id": uuid4(),
            "conversation_id": uuid4(),
            "author_id": uuid4(),
            "recipient_id": uuid4(),
            "client_message_id": uuid4(),
            "content": "Hello",
            "sequence": 1,
            "revision": 0,
            "created_at": datetime.now(UTC),
            **overrides,
        }
    )


def conversation(saved):
    return DirectConversation(
        id=saved.conversation_id,
        participants=(saved.author_id, saved.recipient_id),
        created_at=saved.created_at,
        updated_at=saved.created_at,
        last_sequence=saved.sequence,
    )


@pytest.mark.parametrize("content", ["", " \t\n", "a\0b", "a" * 2001])
def test_direct_text_rules_match_channels(content):
    with pytest.raises(ValidationError):
        DirectSend(
            type="dm.send.v1", recipient_id=uuid4(), client_message_id=uuid4(), content=content
        )
    if content.strip():
        with pytest.raises(ValidationError):
            DirectEdit(
                type="dm.edit.v1", conversation_id=uuid4(), message_id=uuid4(), content=content
            )
    else:
        # Persistence, not client input, decides whether the existing files permit this edit.
        assert (
            DirectEdit(
                type="dm.edit.v1", conversation_id=uuid4(), message_id=uuid4(), content=content
            ).content
            == ""
        )


@pytest.mark.parametrize("identity", ["author_id", "user_id", "session_id", "participants"])
def test_command_rejects_client_identity(identity):
    with pytest.raises(ValidationError):
        DirectSend.model_validate(
            {
                "type": "dm.send.v1",
                "recipient_id": str(uuid4()),
                "client_message_id": str(uuid4()),
                "content": "Hello",
                identity: str(uuid4()),
            }
        )


async def test_send_checks_self_unknown_and_provider_failure_before_persistence():
    store, users = AsyncMock(), AsyncMock()
    store.replay.return_value = None
    store.with_user.return_value = None
    users.allows_contact.return_value = True
    service = DirectService(store, users)
    author = uuid4()
    command = DirectSend(
        type="dm.send.v1", recipient_id=author, client_message_id=uuid4(), content="Hello"
    )
    with pytest.raises(DirectError, match="invalid_request"):
        await service.send(author, command)
    users.allows_contact.assert_not_called()
    users.exists.assert_not_called()
    command = command.model_copy(update={"recipient_id": uuid4()})
    users.exists.return_value = False
    with pytest.raises(DirectError, match="not_found"):
        await service.send(author, command)
    users.allows_contact.side_effect = DirectError("unavailable")
    with pytest.raises(DirectError, match="unavailable"):
        await service.send(author, command)
    store.send.assert_not_called()


async def test_established_conversation_rechecks_directed_contact_without_existence_lookup():
    saved = message()
    store, users = AsyncMock(), AsyncMock()
    store.replay.return_value = None
    store.with_user.return_value = conversation(saved)
    store.send.return_value = saved
    users.allows_contact.return_value = True
    users.exists.side_effect = DirectError("unavailable")
    service = DirectService(store, users)
    for author, recipient in (
        (saved.author_id, saved.recipient_id),
        (saved.recipient_id, saved.author_id),
    ):
        command = DirectSend(
            type="dm.send.v1", recipient_id=recipient, client_message_id=uuid4(), content="Hello"
        )
        assert await service.send(author, command) == saved
        store.with_user.assert_any_await(author, recipient)
        users.allows_contact.assert_any_await(author, recipient)
    users.exists.assert_not_called()
    assert users.allows_contact.await_count == 2
    assert store.send.await_count == 2


async def test_blocked_contact_fails_neutrally_and_unblock_restores_new_sends():
    saved = message()
    store, users = AsyncMock(), AsyncMock()
    store.replay.return_value = None
    store.with_user.return_value = conversation(saved)
    store.send.return_value = saved
    users.allows_contact.side_effect = [False, True]
    service = DirectService(store, users)
    command = DirectSend(
        type="dm.send.v1",
        recipient_id=saved.recipient_id,
        client_message_id=uuid4(),
        content="Hello",
    )

    with pytest.raises(DirectError, match="not_found"):
        await service.send(saved.author_id, command)
    store.send.assert_not_called()

    assert await service.send(saved.author_id, command) == saved
    store.send.assert_awaited_once_with(saved.author_id, command)
    users.exists.assert_not_called()


async def test_committed_retry_resolves_before_directory_and_attempt_conflict_is_preserved():
    saved = message()
    store, users = AsyncMock(), AsyncMock()
    store.replay.return_value = saved
    users.allows_contact.side_effect = DirectError("unavailable")
    users.exists.side_effect = DirectError("unavailable")
    service = DirectService(store, users)
    command = DirectSend(
        type="dm.send.v1",
        recipient_id=saved.recipient_id,
        client_message_id=saved.client_message_id,
        content=saved.content,
    )
    assert await service.send(saved.author_id, command) == saved
    store.replay.side_effect = DirectError("conflict")
    with pytest.raises(DirectError, match="conflict"):
        await service.send(saved.author_id, command.model_copy(update={"recipient_id": uuid4()}))
    users.allows_contact.assert_not_called()
    users.exists.assert_not_called()
    store.send.assert_not_called()


async def test_history_and_mutations_hide_unknown_and_outsider_conversations():
    saved = message()
    store = AsyncMock()
    service = DirectService(store, AsyncMock())
    command = DirectDelete(
        type="dm.delete.v1", conversation_id=saved.conversation_id, message_id=saved.id
    )
    for current in (None, conversation(saved)):
        store.conversation.return_value = current
        with pytest.raises(DirectError, match="not_found"):
            await service.history(uuid4(), saved.conversation_id, 0, None, 50)
        with pytest.raises(DirectError, match="not_found"):
            await service.mutate(uuid4(), command)
    store.history.assert_not_called()
    store.mutate.assert_not_called()
    await service.mutate(saved.author_id, command)
    store.mutate.assert_awaited_once_with(saved.author_id, command)


def test_http_identity_pagination_private_errors_and_bigint_strings(settings):
    app = create_app(settings)
    saved = message(sequence=9007199254740993)
    store = AsyncMock()
    store.conversation.return_value = conversation(saved)
    store.history.return_value = DirectHistory(
        items=[saved], has_more=False, next_cursor=None, through=saved.sequence
    )
    app.dependency_overrides[get_direct_service] = lambda: DirectService(store, AsyncMock())
    client = TestClient(app)
    path = f"/api/v1/messages/direct-conversations/{saved.conversation_id}/messages"
    assert client.get(path).status_code == 401
    headers = {"X-Discordia-User-Id": str(saved.author_id)}
    response = client.get(path, headers=headers)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json()["items"][0]["sequence"] == "9007199254740993"
    assert response.json()["through"] == "9007199254740993"
    for query in ("limit=101", "limit=0", "after=01", "after=-1", "through=9223372036854775808"):
        response = client.get(path + "?" + query, headers=headers)
        assert response.status_code == 422
        assert response.headers["cache-control"] == "no-store"
    response = client.get(path, headers={"X-Discordia-User-Id": str(uuid4())})
    assert response.status_code == 404
    store.conversation.return_value = None
    assert client.get(path, headers=headers).json() == response.json()


@pytest.mark.parametrize(
    "status,body,expected",
    [
        (200, '{"exists":true}', True),
        (200, '{"exists":false}', False),
        (200, '{"exists":"true"}', None),
        (200, '{"exists":true,"email":"hidden"}', None),
        (302, "", None),
        (503, "", None),
    ],
)
async def test_directory_checks_strict_internal_contract(status, body, expected):
    user = uuid4()

    def respond(request):
        assert request.url.path == "/internal/v1/account-existence"
        assert request.headers["x-service-authorization"] == "test-only"
        assert request.content == ('{"user_id":"' + str(user) + '"}').encode()
        return httpx.Response(status, content=body)

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        directory = HttpRecipientDirectory(
            UsersSettings(base_url="http://users.test"),
            InternalServiceIngressSettings(credential="test-only"),
            client,
        )
        if expected is None:
            with pytest.raises(DirectError, match="unavailable"):
                await directory.exists(user)
        else:
            assert await directory.exists(user) is expected


@pytest.mark.parametrize(
    "status,body,expected",
    [
        (200, '{"allowed":true}', True),
        (200, '{"allowed":false}', False),
        (200, '{"allowed":"true"}', None),
        (200, '{"allowed":true,"blocked_by":"hidden"}', None),
        (302, "", None),
        (401, "", None),
        (503, "", None),
    ],
)
async def test_contact_decision_checks_strict_internal_contract(status, body, expected):
    initiator, recipient = uuid4(), uuid4()

    def respond(request):
        assert request.url.path == "/internal/v1/contact-decisions"
        assert request.headers["x-service-authorization"] == "test-only"
        assert (
            request.content
            == (
                '{"initiator_user_id":"'
                + str(initiator)
                + '","recipient_user_id":"'
                + str(recipient)
                + '"}'
            ).encode()
        )
        return httpx.Response(status, content=body)

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        users = HttpRecipientDirectory(
            UsersSettings(base_url="http://users.test"),
            InternalServiceIngressSettings(credential="test-only"),
            client,
        )
        if expected is None:
            with pytest.raises(DirectError, match="unavailable"):
                await users.allows_contact(initiator, recipient)
        else:
            assert await users.allows_contact(initiator, recipient) is expected


async def test_contact_decision_fails_closed_without_configuration_or_on_timeout():
    initiator, recipient = uuid4(), uuid4()

    def timeout(request):
        raise httpx.ReadTimeout("private provider detail", request=request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(timeout)) as client:
        providers = (
            HttpRecipientDirectory(
                UsersSettings(),
                InternalServiceIngressSettings(credential="test-only"),
                client,
            ),
            HttpRecipientDirectory(
                UsersSettings(base_url="http://users.test"),
                InternalServiceIngressSettings(credential=""),
                client,
            ),
            HttpRecipientDirectory(
                UsersSettings(base_url="http://users.test"),
                InternalServiceIngressSettings(credential="test-only"),
                client,
            ),
        )
        for users in providers:
            with pytest.raises(DirectError, match="unavailable"):
                await users.allows_contact(initiator, recipient)


class Socket:
    def __init__(self):
        self.frames = []
        self.closed = None
        self.fail = False

    async def send_json(self, value):
        if self.fail:
            raise WebSocketDisconnect()
        self.frames.append(value)

    async def close(self, code):
        self.closed = code


async def wait_frames(socket, count):
    async with asyncio.timeout(2):
        while len(socket.frames) < count:
            await asyncio.sleep(0.001)


async def setup_direct(saved, adapter=None):
    manager = ConnectionManager(MemoryFanoutAdapter())
    store, directory = AsyncMock(), AsyncMock()
    store.replay.return_value = None
    store.conversation.return_value = conversation(saved)
    store.send.return_value = saved
    directory.allows_contact.return_value = True
    service = DirectService(store, directory)
    direct = DirectMessaging(manager, adapter or MemoryFanoutAdapter(), service)
    manager.direct = direct
    sockets = [Socket(), Socket(), Socket()]
    for socket, user in zip(
        sockets, [saved.author_id, saved.recipient_id, saved.recipient_id], strict=True
    ):
        manager.connect(socket, user, uuid4())
        await direct.connect(socket)
    return manager, direct, sockets


async def test_blocked_socket_send_returns_neutral_error_without_persistence_or_fanout():
    saved = message()
    manager = ConnectionManager(MemoryFanoutAdapter())
    store, users, adapter = AsyncMock(), AsyncMock(), AsyncMock()
    store.replay.return_value = None
    users.allows_contact.return_value = False
    service = DirectService(store, users)
    direct = DirectMessaging(manager, adapter, service)
    manager.direct = direct
    sender = Socket()
    manager.connect(sender, saved.author_id, uuid4())

    await direct.handle(
        sender,
        {
            "type": "dm.send.v1",
            "recipient_id": str(saved.recipient_id),
            "client_message_id": str(uuid4()),
            "content": "Hello",
        },
    )

    assert sender.frames == [{"type": "dm.error.v1", "code": "not_found"}]
    users.allows_contact.assert_awaited_once_with(saved.author_id, saved.recipient_id)
    store.with_user.assert_not_called()
    store.send.assert_not_called()
    adapter.publish.assert_not_called()


async def test_personal_live_delivery_multiple_sessions_duplicates_gaps_and_revocation():
    saved = message()
    manager, direct, (sender, recipient, other_session) = await setup_direct(saved)
    try:
        assert recipient.frames == [{"type": "dm.ready.v1"}]
        command = {
            "type": "dm.send.v1",
            "recipient_id": str(saved.recipient_id),
            "client_message_id": str(saved.client_message_id),
            "content": saved.content,
        }
        await direct.handle(sender, command)
        await wait_frames(recipient, 2)
        await wait_frames(other_session, 2)
        assert sender.frames[1]["type"] == "dm.message_ack.v1"
        assert recipient.frames[-1]["message"]["id"] == str(saved.id)
        duplicate = DirectEvent(type="dm.message_created.v1", message=saved)
        await direct._deliver(recipient, saved.recipient_id, duplicate)
        assert len(recipient.frames) == 2
        later = saved.model_copy(update={"id": uuid4(), "sequence": 3})
        await direct._deliver(
            recipient, saved.recipient_id, DirectEvent(type="dm.message_created.v1", message=later)
        )
        assert recipient.frames[-2]["type"] == "dm.recovery_required.v1"
        identity = manager.identity_for(recipient)
        await manager.handle_session_revocation(*identity)
        assert recipient.closed == 1008
        assert recipient not in direct.users
        assert other_session in direct.users
        await manager.disconnect(other_session)
        assert saved.recipient_id not in direct.tasks
    finally:
        await manager.close()
    assert not direct.tasks and not direct.users


async def test_disconnected_sender_does_not_cancel_publish_and_broker_failure_keeps_ack():
    saved = message()
    manager, direct, (sender, recipient, _) = await setup_direct(saved)
    try:
        sender.fail = True
        with pytest.raises(WebSocketDisconnect):
            await direct._publish(sender, manager.identity_for(sender), saved, "dm.message_ack.v1")
        await wait_frames(recipient, 2)
        sender.fail = False
        direct.adapter.publish = AsyncMock(side_effect=FanoutPublishError())
        await direct._publish(sender, manager.identity_for(sender), saved, "dm.message_ack.v1")
        assert sender.frames[-2]["type"] == "dm.message_ack.v1"
        assert sender.frames[-1]["code"] == "delivery_unavailable"
        assert direct.adapter.publish.await_count == 2
    finally:
        await manager.close()


@pytest.mark.parametrize("exhausted", [False, True])
async def test_unknown_commit_retries_same_commit_without_repeating_writes(exhausted):
    session = AsyncMock()
    session.__aenter__.return_value = session
    ambiguous = OperationFailure(
        "test-only", details={"errorLabels": ["UnknownTransactionCommitResult"]}
    )
    session.commit_transaction.side_effect = [ambiguous] * 5 if exhausted else [ambiguous, None]
    client = MagicMock()
    client.start_session.return_value = session
    repository = DirectRepository(MagicMock(), client)
    write = AsyncMock(return_value="stored")
    if exhausted:
        with pytest.raises(DirectError, match="unavailable"):
            await repository._transaction(write)
    else:
        assert await repository._transaction(write) == "stored"
    assert write.await_count == 1
    assert client.start_session.call_count == 1
    assert session.commit_transaction.await_count == (5 if exhausted else 2)


async def test_transaction_contention_retries_are_bounded():
    session = AsyncMock()
    session.__aenter__.return_value = session
    client = MagicMock()
    client.start_session.return_value = session
    repository = DirectRepository(MagicMock(), client)
    conflict = OperationFailure(
        "test-only", code=112, details={"errorLabels": ["TransientTransactionError"]}
    )
    write = AsyncMock(side_effect=conflict)
    with pytest.raises(DirectError, match="unavailable"):
        await repository._transaction(write)
    assert write.await_count == 5
    session.commit_transaction.assert_not_awaited()


async def test_transient_commit_retries_the_transaction():
    session = AsyncMock()
    session.__aenter__.return_value = session
    client = MagicMock()
    client.start_session.return_value = session
    session.commit_transaction.side_effect = [
        OperationFailure("test-only", details={"errorLabels": ["TransientTransactionError"]}),
        None,
    ]
    operation = AsyncMock(return_value="stored")
    assert await DirectRepository(MagicMock(), client)._transaction(operation) == "stored"
    assert operation.await_count == 2


async def test_new_send_stages_one_content_free_push_event_in_its_transaction_and_replay_none():
    session = AsyncMock()
    session.__aenter__.return_value = session
    client = MagicMock()
    client.start_session.return_value = session
    database = MagicMock()
    database.direct_messages.find_one = AsyncMock(return_value=None)
    database.direct_messages.insert_one = AsyncMock()
    database.direct_conversations.find_one = AsyncMock(return_value=None)
    database.direct_conversations.insert_one = AsyncMock()
    database.__getitem__.return_value.update_one = AsyncMock()
    database.message_outbox.insert_one = AsyncMock()
    repository = DirectRepository(database, client)
    author = uuid4()
    command = DirectSend(
        type="dm.send.v1", recipient_id=uuid4(), client_message_id=uuid4(), content="Secret"
    )

    saved = await repository.send(author, command)

    database.message_outbox.insert_one.assert_awaited_once()
    assert database.message_outbox.insert_one.await_args.kwargs == {"session": session}
    assert session.commit_transaction.await_count == 1
    event = database.message_outbox.insert_one.await_args.args[0]
    assert event["event_type"] == "communications.direct_message_created.v1"
    assert event["payload"] == {
        "conversation_id": saved.conversation_id,
        "message_id": saved.id,
        "author_id": author,
        "recipient_id": command.recipient_id,
        "sequence": "1",
        "created_at": saved.created_at,
    }
    assert event["created_at"] == event["available_at"] == saved.created_at
    assert (event["status"], event["attempt_count"], event["lease_id"]) == ("pending", 0, None)
    assert not {"server_id", "channel_id"}.intersection(event)

    stored = database.direct_messages.insert_one.await_args.args[0]
    database.direct_messages.find_one.return_value = stored
    database.message_outbox.insert_one.reset_mock()
    assert await repository.send(author, command) == saved
    database.message_outbox.insert_one.assert_not_awaited()


async def test_listener_failure_rejects_admission_while_existing_socket_closes():
    saved = message()
    manager, direct, (sender, recipient, other) = await setup_direct(saved)
    closing, release = asyncio.Event(), asyncio.Event()

    async def slow_close(code):
        closing.set()
        await release.wait()

    recipient.close = slow_close
    other.close = slow_close
    direct.adapter.subscribe = MagicMock(side_effect=RuntimeError("test-only"))
    task = direct.tasks[saved.recipient_id]
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    direct.tasks[saved.recipient_id] = asyncio.create_task(
        direct._listen(saved.recipient_id, asyncio.Event())
    )
    await closing.wait()
    newcomer = Socket()
    manager.connect(newcomer, saved.recipient_id, uuid4())
    from app.modules.realtime.adapter import FanoutSubscriptionError

    with pytest.raises(FanoutSubscriptionError):
        await direct.connect(newcomer)
    assert newcomer not in direct.users
    release.set()
    await direct.tasks[saved.recipient_id]
    await manager.close()


async def test_personal_cleanup_can_retry_a_failed_broker_release():
    saved = message()
    manager, direct, sockets = await setup_direct(saved)
    release = direct.adapter.release_subscription
    direct.adapter.release_subscription = AsyncMock(side_effect=RuntimeError("test-only"))
    with pytest.raises(RuntimeError, match="test-only"):
        await direct.disconnect(sockets[0])
    assert sockets[0] in direct.users and saved.author_id in direct.tasks
    direct.adapter.release_subscription = release
    await direct.disconnect(sockets[0])
    assert sockets[0] not in direct.users and saved.author_id not in direct.tasks
    await manager.close()


async def test_revocation_during_personal_admission_cannot_leave_an_orphan_listener():
    saved = message()
    manager = ConnectionManager(MemoryFanoutAdapter())
    service = DirectService(AsyncMock(), AsyncMock())
    adapter = MemoryFanoutAdapter()
    direct = DirectMessaging(manager, adapter, service)
    socket = Socket()
    manager.connect(socket, saved.author_id, uuid4())
    entered, release = asyncio.Event(), asyncio.Event()

    async def prepare(_user):
        entered.set()
        await release.wait()

    adapter.prepare_subscription = prepare
    admission = asyncio.create_task(direct.connect(socket))
    await entered.wait()
    manager.forget_identity(socket)
    release.set()
    await admission
    assert not direct.tasks and not direct.users and not socket.frames
    await direct.close()
