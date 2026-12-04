import { describe, expect, it, vi } from 'vitest';
import { createGatewayServersAdapter } from './gatewayServersAdapter';
import { ServerError } from './servers';

const serverId = '11111111-1111-4111-8111-111111111111';
const channel = {
  id: '33333333-3333-4333-8333-333333333333',
  server_id: serverId,
  name: 'general',
  kind: 'text',
  position: 0,
  version: 1,
  category_id: null,
};

function open(
  channelFields: Record<string, unknown>,
  fields: Record<string, unknown> = {},
) {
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
        channels: [{ ...channel, ...channelFields }],
        categories: [],
        ...fields,
      }),
    ),
  }).open(serverId);
}

describe('navigation send hints', () => {
  it('keeps only a refusal, so a missing hint means the member may write', async () => {
    expect((await open({})).channels[0]).not.toHaveProperty('canSendMessages');
    expect(
      (await open({ can_send_messages: true })).channels[0],
    ).not.toHaveProperty('canSendMessages');
    expect(
      (await open({ can_send_messages: false })).channels[0],
    ).toMatchObject({ canSendMessages: false });
  });

  it.each([null, 'false', 0, {}])(
    'rejects present non-boolean send hint %j',
    async (hint) => {
      await expect(open({ can_send_messages: hint })).rejects.toBeInstanceOf(
        ServerError,
      );
    },
  );

  it('maps the mute deadline and treats null or a missing field as not muted', async () => {
    const deadline = '2026-12-03T18:30:00Z';
    await expect(
      open({ can_send_messages: false }, { mute_expires_at: deadline }),
    ).resolves.toMatchObject({ muteExpiresAt: deadline });
    expect(await open({}, { mute_expires_at: null })).not.toHaveProperty(
      'muteExpiresAt',
    );
    expect(await open({})).not.toHaveProperty('muteExpiresAt');
  });

  it.each([true, 1765218600, 'pronto', {}])(
    'rejects malformed mute deadline %j',
    async (deadline) => {
      await expect(
        open({}, { mute_expires_at: deadline }),
      ).rejects.toBeInstanceOf(ServerError);
    },
  );
});
