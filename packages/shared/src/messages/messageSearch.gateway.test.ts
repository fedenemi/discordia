import { readFileSync } from 'node:fs';
import { afterAll, expect, it } from 'vitest';
import { clearActiveSession, getActiveSession } from '../auth/activeSession';
import { createGatewayLogin } from '../auth/gatewayLogin';
import { createGatewayRolesAdapter } from '../roles/gatewayRolesAdapter';
import { createGatewayProfileNamesReader } from '../profile/gatewayProfileNames';
import { createGatewayMessageSearchReader } from './gatewayMessageSearch';

const fixture = JSON.parse(
  readFileSync(process.env.DISCORDIA_SEARCH_FIXTURE!, 'utf8'),
);
const base = process.env.DISCORDIA_SEARCH_GATEWAY!;
const login = createGatewayLogin(base, 'body');
const read = createGatewayMessageSearchReader(base);
const signal = () => new AbortController().signal;
afterAll(clearActiveSession);

it('consumes real search, roster, names, continuation and denial contracts', async () => {
  await login(fixture.member);
  const request = {
    serverId: fixture.serverId,
    text: 'needle',
    signal: signal(),
  };
  const first = await read(request);
  expect(first.items).toHaveLength(50);
  expect(first.nextCursor).toBeTruthy();
  const next = await read({ ...request, cursor: first.nextCursor! });
  expect(next.items).toHaveLength(4);
  expect(next.nextCursor).toBeNull();
  expect(
    new Set([...first.items, ...next.items].map((item) => item.id)).size,
  ).toBe(54);
  const owner = await read({
    ...request,
    authorId: fixture.ownerId,
    limit: 100,
  });
  expect(owner.items).toHaveLength(52);
  const former = await read({
    ...request,
    text: undefined,
    authorId: fixture.formerId,
  });
  expect(former.items).toHaveLength(1);
  expect((await read({ ...request, text: 'absent' })).items).toEqual([]);
  expect((await read({ ...request, text: 'arbol' })).items).toEqual([]);
  expect(
    (await read({ ...request, text: 'árbol literal .* [x]? &+' })).items,
  ).toHaveLength(1);
  await expect(
    read({ ...request, serverId: fixture.otherServerId }),
  ).rejects.toMatchObject({ code: 'forbidden' });
  const roles = createGatewayRolesAdapter({ apiBaseUrl: base });
  await expect(
    roles.listMembers(fixture.serverId, null, signal()),
  ).rejects.toMatchObject({ code: 'forbidden' });
  await login(fixture.owner);
  const members = await roles.listMembers(fixture.serverId, null, signal());
  expect(
    members.members.some((member) => member.userId === fixture.formerId),
  ).toBe(false);
  const names = await createGatewayProfileNamesReader(base)(
    [fixture.ownerId],
    signal(),
  );
  expect(names.get(fixture.ownerId)).toBe('Search Owner');
  await login(fixture.outsider);
  await expect(read(request)).rejects.toMatchObject({ code: 'forbidden' });
  await login(fixture.owner);
  const catalog = await roles.list(fixture.serverId, null, signal());
  const defaultRole = catalog.roles.find((role) => role.isDefault)!;
  const token = getActiveSession()!.accessToken;
  const path = `${base}/api/v1/servers/${fixture.serverId}/roles/${defaultRole.id}/permissions`;
  const denied = await fetch(path, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ permissions: [], version: defaultRole.version }),
  });
  expect(denied.status).toBe(200);
  const replacement = await denied.json();
  try {
    await login(fixture.member);
    await expect(
      read({ ...request, cursor: first.nextCursor! }),
    ).rejects.toMatchObject({ code: 'forbidden' });
  } finally {
    const restored = await fetch(path, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        permissions: defaultRole.permissions,
        version: replacement.version,
      }),
    });
    expect(restored.status).toBe(200);
  }
  clearActiveSession();
  await expect(read(request)).rejects.toMatchObject({
    code: 'session_expired',
  });
});
