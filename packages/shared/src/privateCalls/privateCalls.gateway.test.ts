/** Explicit disposable-stack probe; never print account credentials or signals. */
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import {
  createGatewaySessionClient,
  type AuthenticatedSession,
} from '../auth/gatewaySessionClient';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { createGatewayDirectAdapter } from '../directMessages/gateway';
import type { DirectConnectionHandle } from '../directMessages/protocol';
import { PrivateCallSession } from './session';
import { deviceFixture } from './fixtures.test-support';
const base =
  process.env.PRIVATE_CALL_GATEWAY_BASE_URL ?? 'http://127.0.0.1:18006';
const accounts: AuthenticatedSession[] = [],
  sockets: WebSocket[] = [];
let owner: PrivateCallSession | undefined,
  dm: DirectConnectionHandle | undefined;
const wait = async (check: () => boolean, milliseconds = 15_000) => {
  const end = Date.now() + milliseconds;
  while (!check()) {
    if (Date.now() > end)
      throw new Error('Timed out awaiting private-call state');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};
function open(url: string, token: string) {
  const socket = new WebSocket(url, [
    'discordia.auth.v1',
    `discordia.jwt.${token}`,
  ]);
  sockets.push(socket);
  return socket;
}
function inbox(socket: WebSocket) {
  const frames: Record<string, unknown>[] = [];
  socket.addEventListener('message', (event) =>
    frames.push(JSON.parse(String(event.data))),
  );
  return async (
    type: string,
    predicate: (frame: Record<string, unknown>) => boolean = () => true,
  ) => {
    const index = () =>
      frames.findIndex((frame) => frame.type === type && predicate(frame));
    await wait(() => index() >= 0, 40_000);
    return frames.splice(index(), 1)[0];
  };
}
afterEach(async () => {
  owner?.dispose();
  owner = undefined;
  dm?.close();
  dm = undefined;
  clearActiveSession();
  sockets.splice(0).forEach((socket) => socket.close());
  for (const session of accounts.splice(0))
    expect(
      (
        await fetch(`${base}/api/v1/users/sessions/current`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${session.accessToken}` },
          signal: AbortSignal.timeout(10_000),
        })
      ).status,
    ).toBe(204);
});
it('integrates Shared call ownership and negotiation through the real Gateway', async () => {
  const client = createGatewaySessionClient({
    apiBaseUrl: base,
    refreshTokenDelivery: 'body',
  });
  for (let index = 0; index < 2; index++)
    accounts.push(
      await client.registerAccount({
        username: 'Private call test',
        email: `call-${randomUUID()}@example.com`,
        password: `Call-${randomUUID()}9A`,
      }),
    );
  const [a, b] = accounts;
  setActiveSession(a);
  const url = new URL('/ws', base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const recipient = open(url.toString(), b.accessToken),
    receive = inbox(recipient);
  await receive('call.ready.v1');
  await receive('dm.ready.v1');
  let ready = false;
  dm = createGatewayDirectAdapter(base, open).connect(
    {
      ready: () => {
        ready = true;
      },
      row: () => {},
      closed: () => {},
      error: () => {},
      recovery: () => {},
    },
    new AbortController().signal,
  );
  await wait(() => ready);
  const row = await dm.command({
    type: 'dm.send.v1',
    recipient_id: b.identity.userId,
    client_message_id: randomUUID(),
    content: 'Private-call isolated test',
  });
  const device = deviceFixture();
  owner = new PrivateCallSession({
    base,
    open,
    createId: randomUUID,
    audio: device.factory,
    refresh: async () =>
      setActiveSession(await client.refreshSession(a.refreshToken)),
  });
  owner.mount();
  owner.resume();
  await wait(() => owner!.getSnapshot().connection === 'ready');
  owner.start(row.conversation_id);
  await wait(() => owner!.getSnapshot().call?.state === 'ringing');
  expect(device.factory).not.toHaveBeenCalled();
  const first = owner.getSnapshot().call!;
  await receive(
    'call.state.v1',
    (frame) => (frame.call as { id: string }).id === first.id,
  );
  recipient.send(
    JSON.stringify({
      type: 'call.accept.v1',
      request_id: randomUUID(),
      call_id: first.id,
    }),
  );
  await wait(() => owner!.getSnapshot().call?.state === 'active');
  await receive(
    'call.signal.v1',
    (frame) => (frame.signal as { type: string }).type === 'offer',
  );
  recipient.send(
    JSON.stringify({
      type: 'call.signal.v1',
      request_id: randomUUID(),
      call_id: first.id,
      signal: { type: 'answer', sdp: 'isolated-answer' },
    }),
  );
  await wait(() => device.peer.setRemoteDescription.mock.calls.length === 1);
  dm.close(); // Personal DM visibility must not end the separate call socket.
  recipient.send(
    JSON.stringify({
      type: 'call.sync.v1',
      request_id: randomUUID(),
      call_id: first.id,
    }),
  );
  const synced = await receive(
    'call.ack.v1',
    (frame) => (frame.call as { id: string })?.id === first.id,
  );
  expect((synced.call as { state: string }).state).toBe('active');
  recipient.send(
    JSON.stringify({
      type: 'call.end.v1',
      request_id: randomUUID(),
      call_id: first.id,
    }),
  );
  await wait(() => owner!.getSnapshot().call?.state === 'ended');
  expect(device.device.close).toHaveBeenCalledOnce();
  owner.start(row.conversation_id);
  await wait(() => owner!.getSnapshot().call?.state === 'ringing');
  const second = owner.getSnapshot().call!;
  recipient.send(
    JSON.stringify({
      type: 'call.reject.v1',
      request_id: randomUUID(),
      call_id: second.id,
    }),
  );
  await wait(() => owner!.getSnapshot().call?.reason === 'rejected');
  expect(device.factory).toHaveBeenCalledOnce();
  recipient.close();
  owner.start(row.conversation_id);
  await wait(() => owner!.getSnapshot().call?.state === 'ringing');
  await wait(() => owner!.getSnapshot().call?.reason === 'no_answer', 40_000);
  expect(device.factory).toHaveBeenCalledOnce();
}, 75_000);
