import { Blob as NodeBlob } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { createElement, type PropsWithChildren } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  createGatewaySessionClient,
  type AuthenticatedSession,
} from '../auth/gatewaySessionClient';
import { createGatewayServersAdapter } from './gatewayServersAdapter';
import { createGatewaySettingsLiveAdapter } from './settingsLive';
import { ServerMetadataCoordinator } from './serverMetadataCoordinator';
import { ServerMetadataSessionProvider } from './serverMetadataSession';
import { useServerSettings } from './useServerSettings';
import type { ServerIconUpload } from './servers';

const input = process.env.DISCORDIA_SETTINGS_TEST_GATEWAY_URL;
if (!input)
  throw new Error('Settings acceptance requires a disposable Gateway origin.');
const gateway = new URL(input);
if (
  gateway.protocol !== 'http:' ||
  !['localhost', '127.0.0.1'].includes(gateway.hostname) ||
  !gateway.port ||
  gateway.pathname !== '/' ||
  gateway.search ||
  gateway.hash ||
  gateway.username ||
  gateway.password
)
  throw new Error(
    'Settings acceptance requires a public loopback Gateway origin.',
  );

// This fixture paces real edge traffic; it dispatches each mutation exactly once.
let dispatch = Promise.resolve();
let nextRequest = 0;
let patches = 0;
const publicFetch: typeof fetch = async (resource, init) => {
  const url = new URL(
    typeof resource === 'string'
      ? resource
      : resource instanceof URL
        ? resource.href
        : resource.url,
  );
  if (url.origin !== gateway.origin)
    throw new Error('Non-Gateway request rejected.');
  new Headers(init?.headers).forEach((_value, name) => {
    if (name.startsWith('x-discordia-'))
      throw new Error('Client supplied trusted identity.');
  });
  dispatch = dispatch.then(async () => {
    const delay = Math.max(0, nextRequest - Date.now());
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    nextRequest = Date.now() + 750;
  });
  await dispatch;
  if (init?.method === 'PATCH') patches++;
  return fetch(resource, init);
};
const sessions = createGatewaySessionClient({
  apiBaseUrl: gateway.origin,
  refreshTokenDelivery: 'body',
  fetch: publicFetch,
});
let owner: AuthenticatedSession;
let member: AuthenticatedSession;
let opened: string;
let unopened: string;
const owners: ServerMetadataCoordinator[] = [];
const frames: {
  type: string;
  server_id?: string;
  settings_version?: string;
}[] = [];
const live = createGatewaySettingsLiveAdapter(gateway.origin, (url, token) => {
  const socket = new WebSocket(url, [
    'discordia.auth.v1',
    `discordia.jwt.${token}`,
  ]);
  socket.addEventListener('message', (event) => {
    frames.push(JSON.parse(String(event.data)));
  });
  return socket;
});
const adapter = (session: AuthenticatedSession, transport = publicFetch) =>
  createGatewayServersAdapter({
    apiBaseUrl: gateway.origin,
    fetch: transport,
    getAuthorization: () => ({
      accessToken: session.accessToken,
      userId: session.identity.userId,
    }),
    settingsLive: live,
  });
const raw = async (
  path: string,
  session: AuthenticatedSession,
  body: unknown,
) => {
  const response = await publicFetch(gateway.origin + path, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${session.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!response.ok)
    throw new Error(`Fixture request failed (${response.status}).`);
  return response.json();
};
async function joinedServer(name: string) {
  const server = await adapter(owner).create({ name, requestId: randomUUID() });
  const invitation = await raw(
    `/api/v1/servers/${server.id}/invitations`,
    owner,
    {},
  );
  const bearer = new URLSearchParams(
    new URL(invitation.invite_url).hash.slice(1),
  ).get('token');
  await raw('/api/v1/servers/invitations/redeem', member, { token: bearer });
  return server.id;
}
beforeAll(async () => {
  const login = (name: string) =>
    sessions.createSession({
      email: `settings-${name}@example.test`,
      password: 'settings-runtime-test-only-password',
    });
  owner = await login('owner');
  member = await login('member');
  opened = await joinedServer('DIS307 opened');
  unopened = await joinedServer('DIS307 unopened');
  const state = process.env.DISCORDIA_SETTINGS_TEST_STATE_FILE;
  if (state) writeFileSync(state, JSON.stringify({ opened, unopened }));
});
afterEach(() => {
  cleanup();
  owners.splice(0).forEach((coordinator) => coordinator.dispose());
  clearActiveSession();
});
afterAll(clearActiveSession);

// Generate tiny, valid lossless test images without a provider or an image library.
function chunk(name: string, body: Buffer) {
  const type = Buffer.from(name);
  let crc = 0xffffffff;
  for (const byte of Buffer.concat([type, body])) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  const size = Buffer.alloc(4);
  size.writeUInt32BE(body.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([size, type, body, checksum]);
}
function image(width: number, height: number): ServerIconUpload {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const pixels = Buffer.alloc((width * 3 + 1) * height);
  const bytes = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return {
    kind: 'web',
    data: new NodeBlob([bytes], { type: 'image/png' }) as Blob,
    fileName: 'settings.png',
    mimeType: 'image/png',
    size: bytes.length,
  };
}

it('saves complete multipart imagery and JSON removals through the real Shared adapter', async () => {
  setActiveSession(owner);
  const settings = adapter(owner).settings!;
  const baseline = await settings.readSettings(opened);
  const saved = await settings.updateSettings(opened, {
    settingsVersion: baseline.settingsVersion,
    name: '  DIS307 media  ',
    icon: { action: 'replace', upload: image(16, 16) },
    banner: { action: 'replace', upload: image(960, 320) },
  });
  expect(saved.name).toBe('DIS307 media');
  expect(saved.iconUrl).toBeTruthy();
  expect(saved.bannerUrl).toBeTruthy();
  expect(await settings.readSettings(opened)).toEqual(saved);
  const detail = await adapter(member).open(opened);
  expect(detail).toMatchObject({
    name: saved.name,
    iconUrl: saved.iconUrl,
    bannerUrl: saved.bannerUrl,
    settingsVersion: saved.settingsVersion,
    canManageServerSettings: false,
  });
  await expect(
    adapter(member).settings!.readSettings(opened),
  ).rejects.toMatchObject({ code: 'denied' });
  await expect(
    settings.updateSettings(opened, {
      settingsVersion: baseline.settingsVersion,
      name: 'Stale',
    }),
  ).rejects.toMatchObject({ code: 'conflict' });
  const removed = await settings.updateSettings(opened, {
    settingsVersion: saved.settingsVersion,
    icon: { action: 'remove' },
    banner: { action: 'remove' },
  });
  expect(removed.iconUrl).toBeUndefined();
  expect(removed.bannerUrl).toBeUndefined();
  expect(await settings.readSettings(opened)).toEqual(removed);
});

it('refreshes unopened scopes on two real Shared feeds and re-admits after scope/lifecycle/token changes', async () => {
  setActiveSession(member);
  const client = adapter(member);
  const list = await client.list();
  const releases: (() => void)[] = [];
  const readyBefore = frames.filter(
    (frame) => frame.type === 'server.settings.ready.v1',
  ).length;
  for (let copy = 0; copy < 2; copy++) {
    const coordinator = new ServerMetadataCoordinator(client);
    owners.push(coordinator);
    coordinator.mount();
    list.servers.forEach(coordinator.observe);
    releases.push(coordinator.retain([opened, unopened]));
  }
  // Both real sockets must establish admission before producing the event.
  await waitFor(
    () =>
      expect(
        frames.filter((frame) => frame.type === 'server.settings.ready.v1')
          .length,
      ).toBe(readyBefore + 4),
    { timeout: 10_000 },
  );
  const settings = adapter(owner).settings!;
  const old = await settings.readSettings(unopened);
  const saved = await settings.updateSettings(unopened, {
    settingsVersion: old.settingsVersion,
    name: 'DIS307 live unopened',
  });
  await waitFor(
    () =>
      expect(
        frames.filter(
          (frame) =>
            frame.type === 'server.settings.invalidated.v1' &&
            frame.server_id === unopened &&
            frame.settings_version === saved.settingsVersion,
        ),
      ).toHaveLength(2),
    { timeout: 15_000 },
  );
  await waitFor(
    () =>
      owners.forEach((c) =>
        expect(c.getSnapshot()[unopened].data?.settingsVersion).toBe(
          saved.settingsVersion,
        ),
      ),
    { timeout: 15_000 },
  );
  expect(owners[0].getSnapshot()[unopened].data?.name).toBe(saved.name);
  owners[0].suspend();
  const newer = await settings.updateSettings(unopened, {
    settingsVersion: saved.settingsVersion,
    name: 'DIS307 foreground recovery',
  });
  expect(owners[0].getSnapshot()[unopened].data?.settingsVersion).toBe(
    saved.settingsVersion,
  );
  owners[0].resume();
  await waitFor(
    () =>
      expect(owners[0].getSnapshot()[unopened].data?.settingsVersion).toBe(
        newer.settingsVersion,
      ),
    { timeout: 15_000 },
  );
  setActiveSession(await sessions.refreshSession(member.refreshToken));
  const final = await settings.updateSettings(unopened, {
    settingsVersion: newer.settingsVersion,
    name: 'DIS307 token renewal',
  });
  await waitFor(
    () =>
      owners.forEach((c) =>
        expect(c.getSnapshot()[unopened].data?.settingsVersion).toBe(
          final.settingsVersion,
        ),
      ),
    { timeout: 15_000 },
  );
  releases[0]();
  const reentered = await settings.updateSettings(unopened, {
    settingsVersion: final.settingsVersion,
    name: 'DIS307 scope re-entry',
  });
  await waitFor(
    () =>
      expect(owners[1].getSnapshot()[unopened].data?.settingsVersion).toBe(
        reentered.settingsVersion,
      ),
    { timeout: 15_000 },
  );
  expect(owners[0].getSnapshot()[unopened].data?.settingsVersion).toBe(
    final.settingsVersion,
  );
  owners[0].retain([opened, unopened]);
  await waitFor(
    () =>
      expect(owners[0].getSnapshot()[unopened].data?.settingsVersion).toBe(
        reentered.settingsVersion,
      ),
    { timeout: 15_000 },
  );
});

function editor(transport = publicFetch) {
  setActiveSession(owner);
  const client = adapter(owner, transport);
  const wrapper = ({ children }: PropsWithChildren) =>
    createElement(ServerMetadataSessionProvider, { adapter: client }, children);
  return {
    client,
    ...renderHook(() => useServerSettings(opened, client, true), { wrapper }),
  };
}
it('preserves dirty edits when a real live hint arrives before its detail read completes', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = editor(async (url, init) => {
    const response = await publicFetch(url, init);
    if (new URL(String(url)).pathname === `/api/v1/servers/${opened}`)
      await gate;
    return response;
  });
  await waitFor(() => expect(h.result.current.baseline).toBeTruthy(), {
    timeout: 10_000,
  });
  const baseline = h.result.current.baseline!;
  act(() => h.result.current.setName('Preserved local draft'));
  await adapter(owner).settings!.updateSettings(opened, {
    settingsVersion: baseline.settingsVersion,
    name: 'Remote owner change',
  });
  await waitFor(() => expect(h.result.current.requiresReload).toBe(true), {
    timeout: 15_000,
  });
  expect(h.result.current.draft.name).toBe('Preserved local draft');
  expect(h.result.current.baseline).toEqual(baseline);
  expect(h.result.current.saveDisabled).toBe(true);
  release();
  await act(() => h.result.current.reload());
  expect(h.result.current.draft.name).toBe('Remote owner change');
  expect(h.result.current.requiresReload).toBe(false);
});

it('keeps an acknowledged save successful when its real navigation refresh fails', async () => {
  let fail = false;
  const h = editor(async (url, init) => {
    const response = await publicFetch(url, init);
    if (fail && new URL(String(url)).pathname === `/api/v1/servers/${opened}`)
      return new Response(null, { status: 503 });
    return response;
  });
  await waitFor(() => expect(h.result.current.baseline).toBeTruthy(), {
    timeout: 10_000,
  });
  fail = true;
  act(() => h.result.current.setName('Acknowledged despite refresh failure'));
  await act(() => h.result.current.save());
  await waitFor(() => expect(h.result.current.refreshError).toBeTruthy(), {
    timeout: 10_000,
  });
  expect(h.result.current.acknowledged?.name).toBe(
    'Acknowledged despite refresh failure',
  );
  expect(h.result.current.uncertain).toBe(false);
  expect((await adapter(owner).settings!.readSettings(opened)).name).toBe(
    'Acknowledged despite refresh failure',
  );
});

it('reconciles a deliberately lost real mutation response without attributing or retrying it', async () => {
  const h = editor(async (url, init) => {
    const response = await publicFetch(url, init);
    if (init?.method === 'PATCH')
      throw new Error('Acceptance driver discarded the acknowledgement');
    return response;
  });
  await waitFor(() => expect(h.result.current.baseline).toBeTruthy(), {
    timeout: 10_000,
  });
  act(() => h.result.current.setName('Committed with lost response'));
  const before = patches;
  await act(async () => {
    await Promise.all([h.result.current.save(), h.result.current.save()]);
  });
  expect(patches - before).toBe(1);
  expect(h.result.current.uncertain).toBe(true);
  await act(() => h.result.current.reconcile());
  expect(h.result.current.acknowledged).toBeUndefined();
  expect(h.result.current.requiresReload).toBe(true);
  expect(h.result.current.draft.name).toBe('Committed with lost response');
  await act(() => h.result.current.reload());
  expect(h.result.current.baseline?.name).toBe('Committed with lost response');
  expect(h.result.current.requiresReload).toBe(false);
  expect(patches - before).toBe(1);
});
