/** Explicit real-service probe. Never run in the unit suite or print credentials/content. */
import { afterEach, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  createGatewaySessionClient,
  type AuthenticatedSession,
} from '../auth/gatewaySessionClient';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { createGatewayUserBlocksAdapter } from '../userBlocks/gatewayUserBlocksAdapter';
import { createGatewayDirectAdapter } from './gateway';
import type { DirectConnectionHandle, DirectRow } from './protocol';
const base = process.env.DIRECT_GATEWAY_BASE_URL ?? 'http://127.0.0.1:18006';
const websocketBase = new URL('/ws', base);
websocketBase.protocol = websocketBase.protocol === 'https:' ? 'wss:' : 'ws:';
const accounts: AuthenticatedSession[] = [];
const sockets: WebSocket[] = [];
const controllers: AbortController[] = [];
const connections: DirectConnectionHandle[] = [];
function browserSocket(url: string, token: string) {
  const socket = new WebSocket(url, [
    'discordia.auth.v1',
    `discordia.jwt.${token}`,
  ]);
  sockets.push(socket);
  return socket;
}
function inbox(socket: WebSocket) {
  const frames: Record<string, unknown>[] = [];
  const waiting = new Set<() => void>();
  socket.addEventListener('message', (event) => {
    frames.push(JSON.parse(String(event.data)));
    waiting.forEach((check) => check());
  });
  return (kind: string, revision?: number) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(check);
        reject(new Error(`Missing ${kind} control`));
      }, 15000);
      const check = () => {
        const index = frames.findIndex(
          (frame) =>
            frame.type === kind &&
            (revision === undefined ||
              (frame.message as DirectRow)?.revision === revision),
        );
        if (index < 0) return;
        clearTimeout(timer);
        waiting.delete(check);
        resolve(frames.splice(index, 1)[0]);
      };
      waiting.add(check);
      check();
    });
}
async function connect(adapter: ReturnType<typeof createGatewayDirectAdapter>) {
  const controller = new AbortController();
  controllers.push(controller);
  let ready!: () => void;
  const admitted = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const connection = adapter.connect(
    {
      ready,
      row: () => {},
      recovery: () => {},
      error: () => {},
      closed: () => {},
    },
    controller.signal,
  );
  connections.push(connection);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      admitted,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('DM admission unavailable')),
          15000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }

  return connection;
}
afterEach(async () => {
  controllers.forEach((controller) => controller.abort());
  connections.forEach((connection) => connection.close());
  sockets.forEach((socket) => socket.close());
  clearActiveSession();
  for (const session of accounts)
    expect(
      (
        await fetch(`${base}/api/v1/users/sessions/current`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${session.accessToken}` },
          signal: AbortSignal.timeout(10000),
        })
      ).status,
    ).toBe(204);
});
it('integrates direct history and directional blocks between two Gateway accounts', async () => {
  const client = createGatewaySessionClient({
    apiBaseUrl: base,
    refreshTokenDelivery: 'body',
  });
  for (let i = 0; i < 2; i++)
    accounts.push(
      await client.registerAccount({
        username: 'DM integration',
        email: `dm-app-${randomUUID()}@example.com`,
        password: `DmTest-${randomUUID()}9A`,
      }),
    );
  const [sender, recipient] = accounts;
  const receive = inbox(
    browserSocket(websocketBase.toString(), recipient.accessToken),
  );
  await receive('dm.ready.v1');
  setActiveSession(sender);
  const adapter = createGatewayDirectAdapter(base, browserSocket);
  const blocks = createGatewayUserBlocksAdapter({ apiBaseUrl: base });
  const connection = await connect(adapter);
  const signal = controllers[0].signal;
  expect(
    await adapter.withRecipient(recipient.identity.userId, signal),
  ).toBeNull();
  const command = {
    type: 'dm.send.v1' as const,
    recipient_id: recipient.identity.userId,
    client_message_id: randomUUID(),
    content: 'Private integration message',
  };
  const saved = await connection.command(command);
  const created = (await receive('dm.message_created.v1')).message as DirectRow;
  expect(created.id === saved.id).toBe(true);
  const replay = await connection.command(command);
  expect(replay.id === saved.id && replay.sequence === saved.sequence).toBe(
    true,
  );
  await connection.command({
    type: 'dm.edit.v1',
    conversation_id: saved.conversation_id,
    message_id: saved.id,
    content: 'Edited integration message',
  });
  await receive('dm.message_updated.v1', 1);
  await connection.command({
    type: 'dm.delete.v1',
    conversation_id: saved.conversation_id,
    message_id: saved.id,
  });
  await receive('dm.message_deleted.v1', 2);
  const list = await adapter.list(signal);
  expect(list.items.length).toBe(1);
  const history = await adapter.history(saved.conversation_id, signal);
  expect(
    history.items.length === 1 &&
      history.items[0].content === null &&
      history.items[0].revision === 2,
  ).toBe(true);

  const blockController = new AbortController();
  controllers.push(blockController);
  setActiveSession(recipient);
  await blocks.block(sender.identity.userId, blockController.signal);
  expect(
    await blocks.state(sender.identity.userId, blockController.signal),
  ).toBe(true);
  setActiveSession(sender);
  await expect(
    connection.command({
      type: 'dm.send.v1',
      recipient_id: recipient.identity.userId,
      client_message_id: randomUUID(),
      content: 'Denied integration message',
    }),
  ).rejects.toMatchObject({ code: 'not_found' });
  const retained = await adapter.history(
    saved.conversation_id,
    controllers[0].signal,
  );
  expect(retained.items).toHaveLength(1);

  setActiveSession(recipient);
  const recipientConnection = await connect(adapter);
  const recipientHistory = await adapter.history(
    saved.conversation_id,
    controllers[2].signal,
  );
  expect(recipientHistory.items[0].deleted_at !== null).toBe(true);
  await recipientConnection.command({
    type: 'dm.send.v1',
    recipient_id: sender.identity.userId,
    client_message_id: randomUUID(),
    content: 'Reply integration message',
  });
  const recovered = await adapter.history(
    saved.conversation_id,
    controllers[2].signal,
    '1',
  );
  expect(
    recovered.items.length === 1 && recovered.items[0].sequence === '2',
  ).toBe(true);
  await blocks.unblock(sender.identity.userId, blockController.signal);
  expect(
    await blocks.state(sender.identity.userId, blockController.signal),
  ).toBe(false);
  setActiveSession(sender);
  const restored = await connection.command({
    type: 'dm.send.v1',
    recipient_id: recipient.identity.userId,
    client_message_id: randomUUID(),
    content: 'Restored integration message',
  });
  expect(restored.sequence).toBe('3');
  const finalHistory = await adapter.history(
    saved.conversation_id,
    controllers[0].signal,
  );
  expect(finalHistory.items).toHaveLength(3);
}, 60000);
