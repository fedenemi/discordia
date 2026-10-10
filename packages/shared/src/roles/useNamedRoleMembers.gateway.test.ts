// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  createGatewaySessionClient,
  type AuthenticatedSession,
} from '../auth/gatewaySessionClient';
import { createGatewayProfileNamesReader } from '../profile/gatewayProfileNames';
import { createGatewayRolesAdapter } from './gatewayRolesAdapter';
import { useNamedRoleMembers } from './useNamedRoleMembers';

const origin = process.env.DISCORDIA_ROLE_TEST_GATEWAY_URL;
const stateFile = process.env.DISCORDIA_ROLE_TEST_STATE_FILE;
if (
  !origin ||
  !stateFile ||
  process.env.DISCORDIA_ROLE_TEST_SUITE !== 'members'
)
  throw new Error(
    'Named-member acceptance requires the isolated members driver.',
  );
const gateway = new URL(origin);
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
  throw new Error(
    'Named-member acceptance requires a disposable loopback Gateway origin.',
  );
const state: unknown = JSON.parse(readFileSync(stateFile, 'utf8'));
if (
  !state ||
  typeof state !== 'object' ||
  !('server_id' in state) ||
  !('default_role_id' in state) ||
  typeof state.server_id !== 'string' ||
  typeof state.default_role_id !== 'string' ||
  Object.keys(state).sort().join(',') !== 'default_role_id,server_id'
)
  throw new Error(
    'Named-member acceptance requires only projected public fixture IDs.',
  );
const serverId = state.server_id;
const roleId = state.default_role_id;
const memberId = '00000000-0000-4000-8000-000000000175';
const ownerId = '00000000-0000-4000-8000-000000000174';
const pagedRoleId = '00000000-0000-4000-8000-000000002195';
const requests: { path: string; ids?: readonly string[] }[] = [];
const publicFetch: typeof fetch = async (input, init) => {
  const url = new URL(
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url,
  );
  const isNames = url.pathname === '/api/v1/users/profile-names';
  const isMembers =
    url.pathname.startsWith(`/api/v1/servers/${serverId}/roles/`) &&
    url.pathname.endsWith('/members');
  if (
    url.origin !== gateway.origin ||
    (!isNames && !isMembers && url.pathname !== '/api/v1/users/sessions')
  )
    throw new Error(
      'Named-member acceptance attempted an unrelated or non-Gateway request.',
    );
  if (
    [...new Headers(init?.headers).keys()].some((key) =>
      key.startsWith('x-discordia-'),
    )
  )
    throw new Error('App supplied a reserved identity header.');
  const ids: readonly string[] | undefined = isNames
    ? JSON.parse(String(init?.body)).user_ids
    : undefined;
  if (ids) {
    expect(ids.length).toBeLessThanOrEqual(50);
    expect(new Set(ids).size).toBe(ids.length);
  }
  const response = await fetch(input, init);
  requests.push({ path: url.pathname, ...(ids ? { ids } : {}) });
  return response;
};
const adapter = createGatewayRolesAdapter({
  apiBaseUrl: gateway.origin,
  fetch: publicFetch,
});
const reader = createGatewayProfileNamesReader(gateway.origin, publicFetch);
let owner: AuthenticatedSession;
beforeAll(async () => {
  const client = createGatewaySessionClient({
    apiBaseUrl: gateway.origin,
    refreshTokenDelivery: 'body',
    fetch: publicFetch,
  });
  owner = await client.createSession({
    email: 'role-owner@example.test',
    password: 'role-catalog-test-only-password',
  });
});
afterEach(() => {
  cleanup();
  clearActiveSession();
  requests.length = 0;
});

describe('named members through real Gateway, Servers and Users', () => {
  it('enriches multiple current assignments with actual Users display names after the authorized member read', async () => {
    setActiveSession(owner);
    requests.length = 0;
    const { result } = renderHook(() =>
      useNamedRoleMembers(serverId, roleId, adapter, reader),
    );
    await waitFor(
      () =>
        expect(
          result.current.members.filter((row) => row.displayName),
        ).toHaveLength(2),
      { timeout: 15_000 },
    );
    expect(result.current.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: memberId,
          displayName: 'Role member',
        }),
        expect.objectContaining({ userId: ownerId, displayName: 'Role owner' }),
      ]),
    );
    expect(result.current.members.map((row) => row.membershipId)).toEqual(
      result.current.members.map((row) => row.membershipId).sort(),
    );
    expect(requests[0].path).toBe(
      `/api/v1/servers/${serverId}/roles/${roleId}/members`,
    );
    expect(requests[1]).toMatchObject({
      path: '/api/v1/users/profile-names',
      ids: expect.arrayContaining([memberId, ownerId]),
    });
    expect(requests).toHaveLength(2);
  });

  it('retains real assignments without Users profiles, with bounded lookups on each explicit continuation', async () => {
    setActiveSession(owner);
    const { result } = renderHook(() =>
      useNamedRoleMembers(serverId, pagedRoleId, adapter, reader),
    );
    await waitFor(
      () =>
        expect(result.current.loaded && !result.current.namesLoading).toBe(
          true,
        ),
      { timeout: 15_000 },
    );
    await waitFor(() =>
      expect(requests.some((request) => request.ids)).toBe(true),
    );
    expect(result.current.members).toHaveLength(50);
    expect(
      result.current.members.every((row) => row.displayName === undefined),
    ).toBe(true);
    expect(result.current.hasMore).toBe(true);
    expect(requests.filter((request) => request.ids)).toHaveLength(1);
    await act(async () => result.current.loadMore());
    await waitFor(
      () => expect(requests.filter((request) => request.ids)).toHaveLength(2),
      { timeout: 15_000 },
    );
    await waitFor(() => expect(result.current.namesLoading).toBe(false));
    // DIS-195 independently removes one pagination anchor; accept either fixture
    // observation without changing its ID-only checks or relying on file order.
    expect(result.current.members.length).toBeGreaterThan(50);
    expect(result.current.hasMore).toBe(false);
    expect(
      result.current.members.every((row) => row.displayName === undefined),
    ).toBe(true);
    const batches = requests
      .filter((request) => request.ids)
      .flatMap((request) => request.ids!);
    expect(new Set(batches).size).toBe(result.current.members.length);
    expect(batches).toEqual(result.current.members.map((row) => row.userId));
    expect(result.current.error).toBeUndefined();
    expect(result.current.namesError).toBeUndefined();
  });
});
