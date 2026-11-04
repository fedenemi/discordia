import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession } from '../auth/activeSession';
import { connectDirectSocket } from './socket';
import { FakeSocket, id, login, peer, row } from './fixtures.test-support';
const send = {
  type: 'dm.send.v1' as const,
  recipient_id: peer,
  client_message_id: row().client_message_id,
  content: 'Hello',
};
function setup() {
  const socket = new FakeSocket();
  const signal = new AbortController();
  const listener = {
    ready: vi.fn(),
    row: vi.fn(),
    recovery: vi.fn(),
    error: vi.fn(),
    closed: vi.fn(),
  };
  const open = vi.fn(() => socket as unknown as WebSocket);
  const connection = connectDirectSocket(
    'https://gateway.test',
    open,
    listener,
    signal.signal,
  );
  return {
    socket,
    signal,
    listener,
    connection,
    open,
    ready: () => {
      socket.receive({ type: 'connected' });
      socket.receive({ type: 'dm.ready.v1' });
    },
  };
}
beforeEach(() => {
  login();
  vi.useFakeTimers();
});
afterEach(() => {
  clearActiveSession();
  vi.useRealTimers();
});
describe('DM socket lifetime and correlation', () => {
  it('uses the existing authenticated socket constructor and waits for DM readiness', async () => {
    const f = setup();
    expect(f.open).toHaveBeenCalledWith('wss://gateway.test/ws', 'test-access');
    f.socket.receive({ type: 'connected' });
    await expect(f.connection.command(send)).rejects.toMatchObject({
      code: 'connection',
    });
    f.socket.receive({ type: 'dm.ready.v1' });
    expect(f.listener.ready).toHaveBeenCalledOnce();
    f.signal.abort();
    expect(f.socket.close).toHaveBeenCalledOnce();
  });
  it('serializes commands, handles ordinary errors and accepts subsequent commands', async () => {
    const f = setup();
    f.ready();
    const pending = f.connection.command(send);
    await expect(f.connection.command(send)).rejects.toMatchObject({
      code: 'busy',
    });
    f.socket.receive({ type: 'dm.error.v1', code: 'invalid_request' });
    await expect(pending).rejects.toMatchObject({ code: 'invalid_request' });
    const next = f.connection.command(send);
    f.socket.receive({ type: 'dm.message_ack.v1', message: row() });
    await expect(next).resolves.toEqual(row());
    f.connection.close();
  });
  it('retires on timeout and never lets a late acknowledgement settle a new command', async () => {
    const f = setup();
    f.ready();
    const pending = expect(f.connection.command(send)).rejects.toMatchObject({
      code: 'uncertain',
    });
    await vi.advanceTimersByTimeAsync(10000);
    await pending;
    expect(f.listener.closed).toHaveBeenCalledOnce();
    f.socket.receive({ type: 'dm.message_ack.v1', message: row() });
    expect(f.listener.row).not.toHaveBeenCalled();
    await expect(f.connection.command(send)).rejects.toMatchObject({
      code: 'connection',
    });
  });
  it('preserves a durable acknowledgement when delivery fails', async () => {
    const f = setup();
    f.ready();
    const pending = f.connection.command(send);
    f.socket.receive({ type: 'dm.message_ack.v1', message: row() });
    f.socket.receive({
      type: 'dm.error.v1',
      code: 'delivery_unavailable',
      message_id: row().id,
    });
    await expect(pending).resolves.toEqual(row());
    expect(f.listener.error).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'delivery_unavailable' }),
    );
    expect(f.socket.close).not.toHaveBeenCalled();
    f.connection.close();
  });
  it('rejects mismatched ACKs, uncertain unavailable and malformed controls safely', async () => {
    const f = setup();
    f.ready();
    const pending = expect(f.connection.command(send)).rejects.toMatchObject({
      code: 'uncertain',
    });
    f.socket.receive({
      type: 'dm.message_ack.v1',
      message: { ...row(), client_message_id: id(99) },
    });
    await pending;
    expect(f.listener.closed).toHaveBeenCalledOnce();
    const g = setup();
    g.ready();
    const uncertain = expect(g.connection.command(send)).rejects.toMatchObject({
      code: 'uncertain',
    });
    g.socket.receive({ type: 'dm.error.v1', code: 'unavailable' });
    await uncertain;
    const h = setup();
    h.ready();
    h.socket.receive({
      type: 'dm.recovery_required.v1',
      conversation_id: 'bad',
    });
    expect(h.listener.closed).toHaveBeenCalledOnce();
  });
  it('rejects foreign session callbacks and invalid local content', async () => {
    const f = setup();
    f.ready();
    await expect(
      f.connection.command({ ...send, content: ' ' }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    login(id(50));
    f.socket.receive({ type: 'dm.message_created.v1', message: row() });
    expect(f.listener.row).not.toHaveBeenCalled();
    f.connection.close();
  });
  it('accepts mutation ACKs and recovery controls without advancing creation state', async () => {
    const f = setup();
    f.ready();
    const pending = f.connection.command({
      type: 'dm.edit.v1',
      conversation_id: row().conversation_id,
      message_id: row().id,
      content: 'changed',
    });
    f.socket.receive({
      type: 'dm.message_edit_ack.v1',
      message: { ...row('1', 1), content: 'changed' },
    });
    await expect(pending).resolves.toMatchObject({ revision: 1 });
    f.socket.receive({
      type: 'dm.recovery_required.v1',
      conversation_id: row().conversation_id,
    });
    expect(f.listener.recovery).toHaveBeenCalledWith(row().conversation_id);
    f.connection.close();
  });
});
