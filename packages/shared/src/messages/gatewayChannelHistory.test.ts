import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  getActiveSession,
  setActiveSession,
} from '../auth/activeSession';
import { createGatewayChannelHistory } from './gatewayChannelHistory';

const serverId = '11111111-1111-4111-8111-111111111111';
const channelId = '22222222-2222-4222-8222-222222222222';
const userId = '33333333-3333-4333-8333-333333333333';

afterEach(clearActiveSession);

function authenticate() {
  setActiveSession({
    accessToken: 'current-memory-token',
    refreshToken: 'refresh-token',
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2099-01-01T00:15:00Z',
    sessionExpiresAt: '2099-01-02T00:00:00Z',
    identity: {
      userId,
      sessionId: '44444444-4444-4444-8444-444444444444',
      isStaff: false,
    },
  });
}

function item(sequence: number) {
  return {
    id: `message-${sequence}`,
    server_id: serverId,
    channel_id: channelId,
    author_id: userId,
    client_message_id: `client-${sequence}`,
    sequence,
    content: `Mensaje ${sequence}`,
    created_at: '2026-09-25T00:00:00Z',
  };
}

describe('Gateway channel history', () => {
  it('sends the current access token and reads an older chronological page', async () => {
    authenticate();
    const request = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            items: [item(8), item(9)],
            has_more: true,
            next_cursor: 8,
          }),
          { status: 200 },
        ),
    );
    const load = createGatewayChannelHistory(
      'https://gateway.example.test/api/v1',
      getActiveSession,
      request,
    );

    const page = await load({ serverId, channelId, before: 10, limit: 2 });

    expect(request).toHaveBeenCalledWith(
      `https://gateway.example.test/api/v1/messages/channels/${channelId}?before=10&limit=2`,
      {
        method: 'GET',
        signal: expect.any(AbortSignal),
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer current-memory-token',
        },
      },
    );
    expect(page.messages.map(({ sequence }) => sequence)).toEqual([8, 9]);
    expect(page.messages[0].own).toBe(true);
    expect(page.nextCursor).toBe(8);
  });

  it('rejects absent sessions, denied access, and malformed history safely', async () => {
    const denied = vi.fn(async () => new Response(null, { status: 403 }));
    const load = createGatewayChannelHistory(
      'https://gateway.example.test',
      getActiveSession,
      denied,
    );
    await expect(load({ serverId, channelId })).rejects.toMatchObject({
      code: 'connection',
    });
    expect(denied).not.toHaveBeenCalled();

    authenticate();
    await expect(load({ serverId, channelId })).rejects.toMatchObject({
      code: 'forbidden',
    });
    const malformed = createGatewayChannelHistory(
      'https://gateway.example.test',
      getActiveSession,
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              items: [item(9), item(8)],
              has_more: false,
              next_cursor: null,
            }),
            { status: 200 },
          ),
      ),
    );
    await expect(malformed({ serverId, channelId })).rejects.toMatchObject({
      code: 'unavailable',
    });
  });
});

describe('HTTP mutation state', () => {
  it('reads edited messages with the same state as live delivery and forwards cancellation', async () => {
    authenticate();
    const controller = new AbortController();
    const request = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            items: [
              {
                ...item(8),
                content: 'Edited',
                revision: 2,
                edited_at: '2026-10-05T12:00:00Z',
                deleted_at: null,
              },
            ],
            has_more: false,
            next_cursor: null,
          }),
          { status: 200 },
        ),
    );
    const load = createGatewayChannelHistory(
      'https://gateway.example.test',
      getActiveSession,
      request,
    );
    const page = await load({ serverId, channelId, signal: controller.signal });
    expect(page.messages[0]).toMatchObject({
      content: 'Edited',
      revision: 2,
      editedAt: '2026-10-05T12:00:00Z',
      own: true,
    });
    expect(request).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });
  it('rejects an invalid edited state rather than displaying unverified history', async () => {
    authenticate();
    const load = createGatewayChannelHistory(
      'https://gateway.example.test',
      getActiveSession,
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              items: [{ ...item(8), revision: 1 }],
              has_more: false,
              next_cursor: null,
            }),
            { status: 200 },
          ),
      ),
    );
    await expect(load({ serverId, channelId })).rejects.toMatchObject({
      code: 'unavailable',
    });
  });
});

it('bounds history recovery and propagates cancellation to the request', async () => {
  authenticate();
  vi.useFakeTimers();
  let received!: AbortSignal;
  const request: typeof fetch = vi.fn(
    (_url, options) =>
      new Promise<Response>((_resolve, reject) => {
        received = options!.signal!;
        received.addEventListener('abort', () => reject(new Error('aborted')), {
          once: true,
        });
      }),
  );
  const load = createGatewayChannelHistory(
    'https://gateway.example.test',
    getActiveSession,
    request,
  );
  const loading = load({ serverId, channelId });
  const rejected = expect(loading).rejects.toMatchObject({
    code: 'unavailable',
  });
  await vi.advanceTimersByTimeAsync(10_000);
  await rejected;
  expect(received.aborted).toBe(true);
  vi.useRealTimers();
  const controller = new AbortController();
  const cancelled = load({ serverId, channelId, signal: controller.signal });
  const cancellation = expect(cancelled).rejects.toMatchObject({
    code: 'unavailable',
  });
  controller.abort();
  await cancellation;
  expect(received.aborted).toBe(true);
});
