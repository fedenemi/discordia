import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { createGatewayModerationAdapter } from './gatewayModerationAdapter';
import { membershipId, serverId, session } from './testFixtures';

const fetcher = vi.fn<typeof fetch>();
const client = () =>
  createGatewayModerationAdapter({
    apiBaseUrl: 'https://gateway.test/',
    fetch: fetcher,
  });
const signal = () => new AbortController().signal;
beforeEach(() => {
  fetcher.mockReset();
  setActiveSession(session);
});
afterEach(() => {
  clearActiveSession();
  vi.useRealTimers();
});

it('deletes only the exact membership with the current bearer token and no body', async () => {
  fetcher.mockResolvedValue(new Response(null, { status: 204 }));
  await client().kick!(serverId, membershipId, signal());
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    `https://gateway.test/api/v1/servers/${serverId}/members/${membershipId}`,
    expect.objectContaining({
      method: 'DELETE',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        Authorization: 'Bearer moderation-test-access',
      },
    }),
  );
  expect(fetcher.mock.calls[0][1]?.body).toBeUndefined();
});

it.each([
  [401, 'session_expired'],
  [403, 'forbidden'],
  [404, 'unavailable'],
  [422, 'invalid_input'],
  [200, 'uncertain'],
  [201, 'uncertain'],
  [409, 'uncertain'],
  [500, 'uncertain'],
])(
  'classifies status %s without replay or upstream details',
  async (status, code) => {
    fetcher.mockResolvedValue(
      new Response('private upstream text', { status: Number(status) }),
    );
    await expect(
      client().kick!(serverId, membershipId, signal()),
    ).rejects.toMatchObject({ code });
    expect(fetcher).toHaveBeenCalledTimes(1);
  },
);

it('retains uncertainty on network failure and rejects invalid targets before dispatch', async () => {
  fetcher.mockRejectedValue(new Error('private network text'));
  await expect(
    client().kick!(serverId, membershipId, signal()),
  ).rejects.toMatchObject({ code: 'uncertain' });
  fetcher.mockClear();
  await expect(
    client().kick!(serverId, 'invalid', signal()),
  ).rejects.toMatchObject({ code: 'invalid_input' });
  expect(fetcher).not.toHaveBeenCalled();
});

it('bounds an unresponsive dispatched DELETE and never automatically retries', async () => {
  vi.useFakeTimers();
  fetcher.mockReturnValue(new Promise(() => undefined));
  const result = client().kick!(serverId, membershipId, signal());
  const assertion = expect(result).rejects.toMatchObject({ code: 'uncertain' });
  await vi.advanceTimersByTimeAsync(15_000);
  await assertion;
  expect(fetcher).toHaveBeenCalledTimes(1);
});
