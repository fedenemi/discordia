import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession } from '../auth/activeSession';
import { PrivateCallSocket } from './socket';
import { call, FakeCallSocket, id, login } from './fixtures.test-support';
const connections: PrivateCallSocket[] = [];
function fixture() {
  const socket = new FakeCallSocket();
  const listener = { ready: vi.fn(), event: vi.fn(), closed: vi.fn() };
  const open = vi.fn(() => socket as unknown as WebSocket);
  const connection = new PrivateCallSocket(
    'https://gateway.example/base',
    open,
    listener,
  );
  connections.push(connection);
  return { socket, listener, connection, open };
}
beforeEach(() => {
  login();
  vi.useFakeTimers();
});
afterEach(() => {
  connections.splice(0).forEach((connection) => connection.close());
  clearActiveSession();
  vi.useRealTimers();
});
it('opens only Gateway /ws using the current access token and waits for call admission', async () => {
  const f = fixture();
  expect(f.open).toHaveBeenCalledWith(
    'wss://gateway.example/ws',
    'test-access',
  );
  await expect(
    f.connection.command({ type: 'call.sync.v1', request_id: id(5) }),
  ).rejects.toMatchObject({ code: 'connection' });
  f.socket.emit({ type: 'connected' });
  f.socket.emit({ type: 'dm.ready.v1' });
  expect(f.listener.ready).not.toHaveBeenCalled();
  f.socket.ready();
  expect(f.listener.ready).toHaveBeenCalledOnce();
});
it('correlates concurrent read/control acknowledgements and rejects mismatched identity', async () => {
  const f = fixture();
  f.socket.ready();
  const start = f.connection.command({
    type: 'call.start.v1',
    request_id: id(5),
    conversation_id: id(21),
  });
  const sync = f.connection.command({
    type: 'call.sync.v1',
    request_id: id(6),
  });
  f.socket.emit({ type: 'call.ack.v1', request_id: id(6), call: null });
  await expect(sync).resolves.toMatchObject({ call: null });
  f.socket.emit({ type: 'call.ack.v1', request_id: id(5), call: call() });
  await expect(start).resolves.toMatchObject({ call: call() });
  const pending = f.connection.command({
    type: 'call.end.v1',
    request_id: id(7),
    call_id: id(20),
  });
  const failure = expect(pending).rejects.toMatchObject({ code: 'uncertain' });
  f.socket.emit({
    type: 'call.ack.v1',
    request_id: id(7),
    call: call({ id: id(99) }),
  });
  await failure;
  expect(f.listener.closed).toHaveBeenCalledOnce();
});
it('keeps safe business refusals correlated while late duplicates settle nothing', async () => {
  const f = fixture();
  f.socket.ready();
  const start = f.connection.command({
    type: 'call.start.v1',
    request_id: id(5),
    conversation_id: id(21),
  });
  const failure = expect(start).rejects.toMatchObject({ code: 'busy' });
  f.socket.emit({ type: 'call.error.v1', request_id: id(5), code: 'busy' });
  await failure;
  f.socket.emit({ type: 'call.error.v1', request_id: id(5), code: 'busy' });
  expect(f.listener.closed).not.toHaveBeenCalled();
});
it('bounds both admission and outstanding requests and closes malformed call frames', async () => {
  const f = fixture();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(f.listener.closed).toHaveBeenCalledOnce();
  const ready = fixture();
  ready.socket.ready();
  ready.socket.emit({ type: 'call.signal.v1', call_id: 'untrusted' });
  expect(ready.socket.close).toHaveBeenCalledOnce();
});
it('a token renewal keeps logical ownership but another login cannot send old commands', async () => {
  const f = fixture();
  f.socket.ready();
  login();
  const command = f.connection.command({
    type: 'call.sync.v1',
    request_id: id(5),
  });
  f.socket.emit({ type: 'call.ack.v1', request_id: id(5), call: null });
  await expect(command).resolves.toBeTruthy();
  login(id(80), id(81));
  await expect(
    f.connection.command({ type: 'call.sync.v1', request_id: id(6) }),
  ).rejects.toMatchObject({ code: 'connection' });
});
