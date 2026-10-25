import { describe, expect, it, vi } from 'vitest';
import { createGatewayServersAdapter } from './gatewayServersAdapter';
import { ServerError } from './servers';

const serverId = '11111111-1111-4111-8111-111111111111';
const channel = {
  id: '33333333-3333-4333-8333-333333333333',
  server_id: serverId,
  name: 'Visible channel',
  kind: 'text',
  position: 1,
  version: 1,
  category_id: null,
};
function client(fields: Record<string, unknown>) {
  return createGatewayServersAdapter({
    apiBaseUrl: 'https://gateway.test',
    getAuthorization: () => ({
      accessToken: 'test-only-access',
      userId: serverId,
    }),
    fetch: vi.fn(async () =>
      Response.json({
        server: {
          id: serverId,
          name: 'Study',
          owner_membership_id: '22222222-2222-4222-8222-222222222222',
        },
        order_version: '1',
        channels: [],
        categories: [],
        can_delete_channels: true,
        ...fields,
      }),
    ),
  });
}
describe('channel override management presentation', () => {
  it('accepts visible channel position gaps without renumbering saved order', async () => {
    const result = await client({
      channels: [
        { ...channel, id: '44444444-4444-4444-8444-444444444444', position: 4 },
        channel,
      ],
    }).open(serverId);
    expect(result.channels.map(({ position }) => position)).toEqual([1, 4]);
  });
  it.each([Number.MAX_SAFE_INTEGER + 1, -1, 0.5])(
    'rejects invalid visible position %s',
    async (position) => {
      await expect(
        client({ channels: [{ ...channel, position }] }).open(serverId),
      ).rejects.toBeInstanceOf(ServerError);
    },
  );
  it('still rejects duplicate positions in one group', async () => {
    await expect(
      client({ channels: [channel, { ...channel, id: serverId }] }).open(
        serverId,
      ),
    ).rejects.toBeInstanceOf(ServerError);
  });
  it('still rejects missing category references and incomplete category ordering', async () => {
    await expect(
      client({ channels: [{ ...channel, category_id: serverId }] }).open(
        serverId,
      ),
    ).rejects.toBeInstanceOf(ServerError);
    await expect(
      client({
        categories: [{ id: serverId, name: 'Section', position: 2 }],
      }).open(serverId),
    ).rejects.toBeInstanceOf(ServerError);
  });
  it.each([true, false])(
    'projects the current %s hint independently of channel deletion',
    async (hint) => {
      expect(
        await client({ can_manage_channel_permissions: hint }).open(serverId),
      ).toMatchObject({
        canManageChannelPermissions: hint,
        canDeleteChannels: true,
      });
    },
  );
  it('does not infer the hint for an older provider or from other permissions', async () => {
    expect(
      await client({ can_manage_roles: true }).open(serverId),
    ).not.toHaveProperty('canManageChannelPermissions');
  });
  it.each([null, 1, 'true', [], {}])(
    'rejects a malformed hint %j',
    async (hint) => {
      await expect(
        client({ can_manage_channel_permissions: hint }).open(serverId),
      ).rejects.toBeInstanceOf(ServerError);
    },
  );
});
