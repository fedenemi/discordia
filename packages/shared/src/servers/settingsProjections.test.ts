import { expect, it, vi } from 'vitest';
import { createGatewayServersAdapter } from './gatewayServersAdapter';
import { serverId, session } from '../notifications/unreadLive.test-support';
const server = {
  id: serverId,
  name: 'Group',
  icon_url: null,
  owner_membership_id: session.identity.userId,
  banner_url: 'https://example.test/banner',
  settings_version: '9007199254740993',
};
function adapter(value: unknown, status = 200) {
  return createGatewayServersAdapter({
    apiBaseUrl: 'https://gateway.test',
    getAuthorization: () => ({
      accessToken: 'fixture',
      userId: session.identity.userId,
    }),
    fetch: vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify(value), { status })),
  });
}
it('maps the same additive metadata in creation, list and detail', async () => {
  const fields = {
    bannerUrl: server.banner_url,
    settingsVersion: server.settings_version,
  };
  await expect(
    adapter({ server, channels: [] }, 201).create({
      name: 'Group',
      requestId: session.identity.userId,
    }),
  ).resolves.toMatchObject(fields);
  expect(
    (await adapter({ servers: [server], next_cursor: null }).list()).servers[0],
  ).toMatchObject(fields);
  await expect(
    adapter({
      server,
      channels: [],
      categories: [],
      order_version: '1',
      can_manage_server_settings: true,
    }).open(serverId),
  ).resolves.toMatchObject({ ...fields, canManageServerSettings: true });
});
it.each([true, false, undefined])(
  'maps the presentation capability %s without inventing authority',
  async (capability) => {
    const backend = {
      server,
      channels: [],
      categories: [],
      order_version: '1',
      ...(capability === undefined
        ? {}
        : { can_manage_server_settings: capability }),
    };
    expect(
      (await adapter(backend).open(serverId)).canManageServerSettings,
    ).toBe(capability === true);
  },
);
it.each([null, 1, 'true', {}])(
  'rejects a malformed settings capability %s',
  async (capability) => {
    await expect(
      adapter({
        server,
        channels: [],
        categories: [],
        order_version: '1',
        can_manage_server_settings: capability,
      }).open(serverId),
    ).rejects.toThrow();
  },
);
it('keeps older backend ordinary reads usable with no fabricated version', async () => {
  const { banner_url: _banner, settings_version: _version, ...old } = server;
  expect(
    (await adapter({ servers: [old], next_cursor: null }).list()).servers[0]
      .settingsVersion,
  ).toBeUndefined();
});
