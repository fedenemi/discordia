import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  clearActiveSession,
  getActiveSession,
  setActiveSession,
} from '../auth/activeSession';
import {
  createGatewaySessionClient,
  type AuthenticatedSession,
} from '../auth/gatewaySessionClient';
import { createGatewayServersAdapter } from '../servers/gatewayServersAdapter';
import { createGatewayRolesAdapter } from './gatewayRolesAdapter';
import { createGatewayChannelRoleOverridesAdapter } from './gatewayChannelRoleOverridesAdapter';
import type {
  ChannelRoleOverrides,
  ChannelRoleOverrideScope,
} from './channelRoleOverrides';

// The isolated driver supplies only IDs. Tokens stay in the session client and
// memory; this suite must fail rather than silently skip when inputs are absent.
const origin = process.env.DISCORDIA_ROLE_TEST_GATEWAY_URL;
const stateFile = process.env.DISCORDIA_ROLE_TEST_STATE_FILE;
if (!origin || !stateFile)
  throw new Error(
    'Overrides acceptance requires the isolated role Gateway runner.',
  );
const gateway = new URL(origin);
if (
  gateway.protocol !== 'http:' ||
  !['localhost', '127.0.0.1'].includes(gateway.hostname) ||
  !gateway.port ||
  gateway.username ||
  gateway.password ||
  gateway.pathname !== '/' ||
  gateway.search ||
  gateway.hash
)
  throw new Error(
    'Overrides acceptance requires a disposable loopback Gateway.',
  );
const state = JSON.parse(readFileSync(stateFile, 'utf8')) as Record<
  string,
  unknown
>;
if (
  typeof state.server_id !== 'string' ||
  typeof state.default_role_id !== 'string'
)
  throw new Error('Override fixture IDs are missing.');
const serverId = state.server_id;
const roleId = state.default_role_id;
let nextRequest = 0;
let loseSaveResponse = false;
let putCount = 0;

const publicFetch: typeof fetch = async (input, init) => {
  const url = new URL(
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url,
  );
  if (url.origin !== gateway.origin)
    throw new Error('Acceptance attempted to bypass Gateway.');
  const headers = new Headers(init?.headers);
  headers.forEach((_value, key) => {
    if (key.startsWith('x-discordia-'))
      throw new Error('Reserved identity header.');
  });
  const slot = Math.max(Date.now(), nextRequest);
  nextRequest = slot + 750;
  if (slot > Date.now())
    await new Promise((resolve) => setTimeout(resolve, slot - Date.now()));
  const response = await fetch(input, init);
  if (url.pathname.includes('/role-overrides/')) {
    expect(init?.cache).toBe('no-store');
    expect(response.headers.get('cache-control')).toBe('no-store');
    if (init?.method === 'PUT') {
      putCount++;
      if (loseSaveResponse) {
        loseSaveResponse = false;
        await response.arrayBuffer();
        throw new Error(
          'Deliberately lost acknowledgement after the real save.',
        );
      }
    }
  }
  return response;
};
const adapter = createGatewayChannelRoleOverridesAdapter({
  apiBaseUrl: gateway.origin,
  fetch: publicFetch,
});
const roles = createGatewayRolesAdapter({
  apiBaseUrl: gateway.origin,
  fetch: publicFetch,
});
const navigation = createGatewayServersAdapter({
  apiBaseUrl: gateway.origin,
  fetch: publicFetch,
  getAuthorization: () => {
    const session = getActiveSession();
    return session
      ? { accessToken: session.accessToken, userId: session.identity.userId }
      : undefined;
  },
});
const sessions = createGatewaySessionClient({
  apiBaseUrl: gateway.origin,
  refreshTokenDelivery: 'body',
  fetch: publicFetch,
});
const signal = () => new AbortController().signal;
let owner: AuthenticatedSession;
let member: AuthenticatedSession;
let scope: ChannelRoleOverrideScope;
let unrelatedChannel: string;
let current: ChannelRoleOverrides;
let originalRole: unknown;
beforeAll(async () => {
  const login = (email: string) =>
    sessions.createSession({
      email,
      password: 'role-catalog-test-only-password',
    });
  owner = await login('role-owner@example.test');
  member = await login('role-member@example.test');
  setActiveSession(owner);
  const detail = await navigation.open(serverId);
  const text = detail.channels.find((channel) => channel.kind === 'text');
  const voice = detail.channels.find((channel) => channel.kind === 'voice');
  if (!text || !voice)
    throw new Error('Override bootstrap needs text and voice channels.');
  scope = { serverId, roleId, channelId: text.id };
  unrelatedChannel = voice.id;
  expect(detail.canManageChannelPermissions).toBe(true);
  originalRole = (await roles.list(serverId, null, signal())).roles.find(
    (role) => role.id === roleId,
  );
});
afterAll(clearActiveSession);
beforeEach(() => {
  setActiveSession(owner);
  loseSaveResponse = false;
});

describe(
  'Shared overrides through real Gateway, Users and Servers',
  { concurrent: false, shuffle: false },
  () => {
    it('reads inheritance and saves one channel without changing the server role', async () => {
      current = await adapter.read(scope, signal());
      expect(current).toMatchObject({
        ...scope,
        allow: [],
        deny: [],
        version: '1',
      });
      current = await adapter.replace(
        scope,
        { version: current.version, allow: [], deny: ['send_messages'] },
        signal(),
      );
      expect(current).toMatchObject({ deny: ['send_messages'], version: '2' });
      expect(
        (await roles.list(serverId, null, signal())).roles.find(
          (role) => role.id === roleId,
        ),
      ).toEqual(originalRole);
    });
    it('rejects stale edits including another role changed in the same channel', async () => {
      await expect(
        adapter.replace(scope, { version: '1', allow: [], deny: [] }, signal()),
      ).rejects.toMatchObject({ code: 'version_conflict' });
      const other = await roles.create(
        serverId,
        { name: 'Channel override parallel role' },
        signal(),
      );
      const pair = { ...scope, roleId: other.id };
      const absent = await adapter.read(pair, signal());
      expect(absent).toMatchObject({
        version: current.version,
        allow: [],
        deny: [],
      });
      const changed = await adapter.replace(
        pair,
        { version: absent.version, allow: ['view_channels'], deny: [] },
        signal(),
      );
      await expect(
        adapter.replace(
          scope,
          { version: current.version, allow: [], deny: [] },
          signal(),
        ),
      ).rejects.toMatchObject({ code: 'version_conflict' });
      const cleared = await adapter.replace(
        pair,
        { version: changed.version, allow: [], deny: [] },
        signal(),
      );
      current = await adapter.read(scope, signal());
      expect(current.version).toBe(cleared.version);
    });
    it('withdraws only the denied channel while preserving membership, another channel and login', async () => {
      current = await adapter.replace(
        scope,
        {
          version: current.version,
          allow: [],
          deny: ['send_messages', 'view_channels'],
        },
        signal(),
      );
      setActiveSession(member);
      const detail = await navigation.open(serverId);
      expect(detail.canManageChannelPermissions).toBe(false);
      expect(
        detail.channels.some((channel) => channel.id === scope.channelId),
      ).toBe(false);
      expect(
        detail.channels.some((channel) => channel.id === unrelatedChannel),
      ).toBe(true);
      expect(getActiveSession()?.identity).toEqual(member.identity);
      await expect(adapter.read(scope, signal())).rejects.toMatchObject({
        code: 'forbidden',
      });
      await expect(
        adapter.replace(
          scope,
          { version: current.version, allow: [], deny: [] },
          signal(),
        ),
      ).rejects.toMatchObject({ code: 'forbidden' });
      setActiveSession(owner);
      expect(await adapter.read(scope, signal())).toEqual(current);
    });
    it('reconciles a truly committed but lost save by read without replay', async () => {
      const before = putCount;
      loseSaveResponse = true;
      await expect(
        adapter.replace(
          scope,
          { version: current.version, allow: [], deny: [] },
          signal(),
        ),
      ).rejects.toMatchObject({ code: 'update_uncertain' });
      expect(putCount).toBe(before + 1);
      const recovered = await adapter.read(scope, signal());
      expect(recovered).toMatchObject({ allow: [], deny: [] });
      expect(BigInt(recovered.version)).toBeGreaterThan(
        BigInt(current.version),
      );
      expect(putCount).toBe(before + 1);
      const noOp = await adapter.replace(
        scope,
        { version: recovered.version, allow: [], deny: [] },
        signal(),
      );
      expect(noOp.version).toBe(recovered.version);
      setActiveSession(member);
      expect(
        (await navigation.open(serverId)).channels.some(
          (channel) => channel.id === scope.channelId,
        ),
      ).toBe(true);
    });
  },
);
