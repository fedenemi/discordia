import { readFileSync } from 'node:fs';
import { act } from 'react';
import { beforeAll, expect, it } from 'vitest';
import {
  createGatewayChannelRoleOverridesAdapter,
  createGatewayRolesAdapter,
  createGatewayServersAdapter,
  createGatewaySessionClient,
  getActiveSession,
  RoleError,
  setActiveSession,
  type AuthenticatedSession,
  type ServerDetail,
  type ServerRole,
} from '@discordia/shared';
import {
  click,
  control,
  controls,
  open,
  reviewAndSave,
  select,
  text,
} from '../../../tests/channelPermissionsWorkspace';

const origin = process.env.DISCORDIA_ROLE_TEST_GATEWAY_URL;
const stateFile = process.env.DISCORDIA_ROLE_TEST_STATE_FILE;
if (!origin || !stateFile)
  throw new Error('Use the isolated role overrides Gateway runner.');
const gateway = new URL(origin);
if (
  gateway.protocol !== 'http:' ||
  !['127.0.0.1', 'localhost'].includes(gateway.hostname) ||
  !gateway.port ||
  gateway.username ||
  gateway.password ||
  gateway.pathname !== '/' ||
  gateway.search ||
  gateway.hash
)
  throw new Error('Native acceptance requires the disposable loopback Gateway.');
const state = JSON.parse(readFileSync(stateFile, 'utf8')) as Record<string, unknown>;
if (typeof state.server_id !== 'string' || typeof state.default_role_id !== 'string')
  throw new Error('Native acceptance fixture IDs are missing.');
const serverId = state.server_id;
const roleId = state.default_role_id;
let nextRequest = 0;
let loseReply = false;
let puts = 0;

// Preserve the actual native component and Shared HTTP stack. Only discard a
// reply after the real provider committed, to demonstrate uncertain recovery.
const publicFetch: typeof fetch = async (input, init) => {
  const url = new URL(
    typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
  );
  if (url.origin !== gateway.origin)
    throw new Error('Native acceptance bypassed Gateway.');
  const slot = Math.max(Date.now(), nextRequest);
  nextRequest = slot + 750;
  if (slot > Date.now())
    await new Promise(resolve => setTimeout(resolve, slot - Date.now()));
  const response = await fetch(input, init);
  if (init?.method === 'PUT' && url.pathname.includes('/role-overrides/')) {
    puts++;
    if (loseReply) {
      loseReply = false;
      await response.arrayBuffer();
      throw new Error('Discarded a real save acknowledgement.');
    }
  }
  return response;
};
const adapter = createGatewayChannelRoleOverridesAdapter({
  apiBaseUrl: origin,
  fetch: publicFetch,
});
const rolesAdapter = createGatewayRolesAdapter({
  apiBaseUrl: origin,
  fetch: publicFetch,
});
const navigation = createGatewayServersAdapter({
  apiBaseUrl: origin,
  fetch: publicFetch,
  getAuthorization: () => {
    const session = getActiveSession();
    return session
      ? { accessToken: session.accessToken, userId: session.identity.userId }
      : undefined;
  },
});
const sessions = createGatewaySessionClient({
  apiBaseUrl: origin,
  refreshTokenDelivery: 'body',
  fetch: publicFetch,
});
const signal = () => new AbortController().signal;
let owner: AuthenticatedSession;
let member: AuthenticatedSession;
let server: ServerDetail;
let role: ServerRole;

async function settled(check: () => boolean) {
  await expect
    .poll(
      async () => {
        await act(async () => new Promise(resolve => setTimeout(resolve, 30)));
        return check();
      },
      { timeout: 20_000, interval: 50 },
    )
    .toBe(true);
}

async function choose(view: Awaited<ReturnType<typeof open>>, channelName: string) {
  await click(view.root, 'Permisos por canal');
  await settled(() => !text(view.root).includes('Cargando roles…'));
  // A catalog denial may already withdraw selection before the pair read.
  if (text(view.root).includes(new RoleError('forbidden').message)) return;
  await select(view.root, 'Buscar canal', channelName);
  await select(view.root, 'Buscar rol en la lista cargada', `${role.name} · ${role.id}`);
  await settled(
    () =>
      controls(view.root, 'Enviar mensajes: Heredar').length > 0 ||
      text(view.root).includes(new RoleError('forbidden').message),
  );
}

beforeAll(async () => {
  owner = await sessions.createSession({
    email: 'role-owner@example.test',
    password: 'role-catalog-test-only-password',
  });
  member = await sessions.createSession({
    email: 'role-member@example.test',
    password: 'role-catalog-test-only-password',
  });
  setActiveSession(owner);
  server = await navigation.open(serverId);
  const candidate = (await rolesAdapter.list(serverId, null, signal())).roles.find(
    item => item.id === roleId,
  );
  if (!candidate) throw new Error('Native acceptance default role is missing.');
  role = candidate;
});

// Test renderer drives real native controls, not an installed Android renderer.
// APK, layout, touch and spoken accessibility acceptance stay separate.
it('native controls save one channel, recover a lost reply and retain global grants', async () => {
  setActiveSession(owner);
  const channel = server.channels.find(item => item.kind === 'text')!;
  const other = server.channels.find(item => item.kind === 'voice')!;
  expect(channel && other).toBeTruthy();
  const scope = { serverId, channelId: channel.id, roleId };
  const original = await adapter.read(scope, signal());
  const unrelated = await adapter.read({ ...scope, channelId: other.id }, signal());
  const view = await open(undefined, { server, adapter, rolesAdapter });
  await choose(view, channel.name);
  const first = original.deny.includes('send_messages') ? 'Permitir' : 'Denegar';
  await click(view.root, `Enviar mensajes: ${first}`);
  await reviewAndSave(view.root);
  await settled(() => text(view.root).includes('Permisos guardados en este canal.'));
  expect(text(view.root)).toContain('Permisos guardados en este canal.');
  const saved = await adapter.read(scope, signal());
  expect(first === 'Denegar' ? saved.deny : saved.allow).toContain('send_messages');
  const otherResult = await adapter.read({ ...scope, channelId: other.id }, signal());
  // Access version invalidates the server; the other channel's rules and edit
  // revision remain unchanged even when that server-wide counter advances.
  expect(otherResult).toMatchObject({
    allow: unrelated.allow,
    deny: unrelated.deny,
    version: unrelated.version,
  });
  expect(
    (await rolesAdapter.list(serverId, null, signal())).roles.find(
      item => item.id === roleId,
    ),
  ).toEqual(role);
  loseReply = true;
  const before = puts;
  await click(
    view.root,
    `Enviar mensajes: ${first === 'Denegar' ? 'Permitir' : 'Denegar'}`,
  );
  await reviewAndSave(view.root);
  await settled(() =>
    text(view.root).includes(new RoleError('update_uncertain').message),
  );
  expect(text(view.root)).toContain(new RoleError('update_uncertain').message);
  expect(control(view.root, 'Revisar cambios').props.disabled).toBe(true);
  await click(view.root, 'Leer permisos guardados');
  await settled(() => controls(view.root, 'Usar permisos guardados').length > 0);
  await click(view.root, 'Usar permisos guardados');
  expect(puts).toBe(before + 1);
  const latest = await adapter.read(scope, signal());
  await adapter.replace(
    scope,
    { allow: original.allow, deny: original.deny, version: latest.version },
    signal(),
  );
});

it('a stale owner navigation hint cannot give an ordinary member editor authority', async () => {
  setActiveSession(member);
  const view = await open(undefined, { server, adapter, rolesAdapter });
  await choose(view, server.channels.find(item => item.kind === 'text')!.name);
  await settled(() => text(view.root).includes(new RoleError('forbidden').message));
  expect(text(view.root)).toContain(new RoleError('forbidden').message);
  expect(
    view.root.queryAll(node => node.props.accessibilityRole === 'radio'),
  ).toHaveLength(0);
  expect(getActiveSession()?.identity.sessionId).toBe(member.identity.sessionId);
});
