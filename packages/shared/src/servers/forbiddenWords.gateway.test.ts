import { randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { afterEach, expect, it } from 'vitest';
import { createGatewaySessionClient } from '../auth/gatewaySessionClient';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { createGatewayChannelMessagesAdapter } from '../messages/gatewayChannelMessagesAdapter';
import type { ChannelMessagesConnection } from '../messages/channelMessages';
import { createGatewayServersAdapter } from './gatewayServersAdapter';
const input = process.env.DISCORDIA_FILTER_GATEWAY;
if (!input)
  throw new Error('Use the disposable forbidden-word Gateway runner.');
const gateway = new URL(input);
if (
  gateway.protocol !== 'http:' ||
  !['127.0.0.1', 'localhost'].includes(gateway.hostname) ||
  !gateway.port ||
  gateway.pathname !== '/' ||
  gateway.search ||
  gateway.hash ||
  gateway.username ||
  gateway.password
)
  throw new Error('A public loopback Gateway origin is required.');
const connections: ChannelMessagesConnection[] = [];
afterEach(() => {
  connections.forEach((connection) => connection.close());
  clearActiveSession();
});

// Pace edge requests to keep acceptance below the ordinary Gateway rate limit.
let nextRequest = 0;
const publicFetch: typeof fetch = async (resource, init) => {
  const url = new URL(String(resource));
  if (url.origin !== gateway.origin)
    throw new Error('Only Gateway traffic is allowed.');
  await new Promise((resolve) =>
    setTimeout(resolve, Math.max(0, nextRequest - Date.now())),
  );
  nextRequest = Date.now() + 750;
  return fetch(resource, init);
};
async function outage(marker: 'stop-servers' | 'restart-servers') {
  const state = process.env.DISCORDIA_FILTER_STATE;
  if (!state)
    throw new Error('Disposable runtime state directory is required.');
  writeFileSync(`${state}/${marker}`, '');
  const deadline = Date.now() + 45_000;
  while (!existsSync(`${state}/${marker}-continue`)) {
    if (Date.now() > deadline)
      throw new Error('Runtime orchestration timed out.');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
it('consumes real Servers revisions and Communications refusals through the production Shared adapters', async () => {
  const client = createGatewaySessionClient({
    apiBaseUrl: gateway.origin,
    refreshTokenDelivery: 'body',
    fetch: publicFetch,
  });
  const register = (name: string) =>
    client.registerAccount({
      username: name,
      email: `${randomUUID()}@example.com`,
      password: 'RuntimeTest-only1!',
    });
  const owner = await register('Filter owner');
  const member = await register('Filter member');
  const servers = (session = owner) =>
    createGatewayServersAdapter({
      apiBaseUrl: gateway.origin,
      fetch: publicFetch,
      getAuthorization: () => ({
        accessToken: session.accessToken,
        userId: session.identity.userId,
      }),
    });
  const server = await servers().create({
    name: 'Filter runtime',
    requestId: randomUUID(),
  });
  const rawPost = async (
    path: string,
    body: unknown,
    token = owner.accessToken,
  ) => {
    const response = await publicFetch(gateway.origin + path, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!response.ok)
      throw new Error(`Runtime fixture failed (${response.status}).`);
    return response.json();
  };
  const invitation = await rawPost(
    `/api/v1/servers/${server.id}/invitations`,
    {},
  );
  const bearer = new URLSearchParams(
    new URL(invitation.invite_url).hash.slice(1),
  ).get('token');
  await rawPost(
    '/api/v1/servers/invitations/redeem',
    { token: bearer },
    member.accessToken,
  );
  const channel = await servers().createChannel(server.id, {
    name: 'filter-runtime',
    kind: 'text',
  });
  const words = servers().forbiddenWords!;
  const baseline = await words.read(server.id);
  expect(baseline.words).toEqual([]);
  const saved = await words.replace(server.id, {
    words: [' SOL ', 'sol', 'Straße', 'solución'],
    version: baseline.version,
  });
  expect(saved.words).toEqual(['sol', 'solución', 'strasse']);
  expect((await words.read(server.id)).version).toBe(saved.version);
  await expect(
    words.replace(server.id, { words: [], version: baseline.version }),
  ).rejects.toMatchObject({ code: 'conflict' });
  await expect(
    servers(member).forbiddenWords!.read(server.id),
  ).rejects.toMatchObject({ code: 'denied' });
  await expect(
    servers(member).forbiddenWords!.replace(server.id, {
      words: [],
      version: saved.version,
    }),
  ).rejects.toMatchObject({ code: 'denied' });
  await expect(
    words.replace(server.id, {
      words: ['a'.repeat(65)],
      version: saved.version,
    }),
  ).rejects.toMatchObject({ code: 'validation' });
  setActiveSession(owner);
  const messages = createGatewayChannelMessagesAdapter(
    gateway.origin,
    (url, token) =>
      new WebSocket(url, ['discordia.auth.v1', `discordia.jwt.${token}`]),
  );
  const failures: unknown[] = [];
  const connection = await messages.connect(
    { serverId: server.id, channelId: channel.id },
    {
      onStatus() {},
      onMessage() {},
      onError(error) {
        failures.push(error);
      },
    },
  );
  connections.push(connection);
  const send = (content: string) =>
    connection.send({
      serverId: server.id,
      channelId: channel.id,
      clientMessageId: randomUUID(),
      content,
    });
  await expect(send('El SOL!')).rejects.toMatchObject({
    code: 'forbidden_word',
  });
  await expect(send('STRASSE')).rejects.toMatchObject({
    code: 'forbidden_word',
  });
  const accepted = await send('girasol y solucion');
  await expect(
    connection.edit!({
      channelId: channel.id,
      messageId: accepted.id,
      content: 'solución',
    }),
  ).rejects.toMatchObject({ code: 'forbidden_word' });
  expect(
    (
      await messages.loadHistory({ serverId: server.id, channelId: channel.id })
    ).messages.map((message) => message.content),
  ).toEqual(['girasol y solucion']);
  await outage('stop-servers');
  await expect(send('safe draft')).rejects.toMatchObject({
    code: 'message_filter_unavailable',
  });
  await outage('restart-servers');
  const cleared = await words.replace(server.id, {
    words: [],
    version: saved.version,
  });
  expect(cleared.words).toEqual([]);
  await expect(
    connection.edit!({
      channelId: channel.id,
      messageId: accepted.id,
      content: 'sol',
    }),
  ).resolves.toMatchObject({ content: 'sol' });
  await expect(send('SOL')).resolves.toMatchObject({ content: 'SOL' });
  expect(failures).toEqual([]);
});
