import { afterEach, expect, it, vi } from 'vitest';
import { clearActiveSession } from '../auth/activeSession';
import { login } from '../directMessages/fixtures.test-support';
import {
  createGatewayProfileReader,
  createGatewayProfileUpdater,
} from './gatewayProfile';

afterEach(() => {
  clearActiveSession();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const wire = {
  name: 'Member',
  avatar: null,
  description: '',
  registered_at: '2026-01-01',
  activity_preference: 'invisible',
};
it('reads and validates private preferences without adding them to public profile names', async () => {
  login();
  const fetcher = vi.fn(async () => Response.json(wire));
  const reader = createGatewayProfileReader('https://gateway.test', {
    fetch: fetcher,
  });
  expect(
    (await reader({ email: 'test@example.test', displayName: 'Member' }))
      .activityPreference,
  ).toBe('invisible');
  fetcher.mockResolvedValueOnce(
    Response.json({ ...wire, activity_preference: 'offline' }),
  );
  await expect(
    reader({ email: 'test@example.test', displayName: 'Member' }),
  ).rejects.toMatchObject({ code: 'unexpected_response' });
});
it('sends a preference-only multipart update and rejects invalid values before I/O', async () => {
  login();
  const fetcher = vi.fn(async () => Response.json(wire));
  const update = createGatewayProfileUpdater('https://gateway.test', {
    fetch: fetcher,
  });
  await update({ activityPreference: 'invisible' });
  const options = fetcher.mock.calls[0] as unknown as [string, RequestInit];
  expect([...(options[1].body as FormData).entries()]).toEqual([
    ['activity_preference', 'invisible'],
  ]);
  await expect(
    update({ activityPreference: 'offline' as 'automatic' }),
  ).rejects.toMatchObject({ code: 'invalid_profile' });
  expect(fetcher).toHaveBeenCalledOnce();
});

it('bounds uncertain writes even when native fetch ignores cancellation', async () => {
  vi.useFakeTimers();
  login();
  const fetcher = vi.fn<typeof fetch>(() => new Promise(() => {}));
  const update = createGatewayProfileUpdater('https://gateway.test', {
    fetch: fetcher,
  });
  const rejected = expect(
    update({ activityPreference: 'invisible' }),
  ).rejects.toMatchObject({ code: 'network_error' });
  await vi.advanceTimersByTimeAsync(10_000);
  await rejected;
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it('bounds body parsing and works without the AbortSignal static timeout API', async () => {
  login();
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
    throw new Error('Unsupported on Android');
  });
  const reader = createGatewayProfileReader('https://gateway.test', {
    fetch: vi.fn(async () => Response.json(wire)),
  });
  expect(
    (await reader({ email: 'test@example.test', displayName: 'Member' }))
      .activityPreference,
  ).toBe('invisible');
  vi.useFakeTimers();
  const response = Response.json(wire);
  response.json = vi.fn(() => new Promise(() => {}));
  const stalled = createGatewayProfileReader('https://gateway.test', {
    fetch: vi.fn(async () => response),
  });
  const rejected = expect(
    stalled({ email: 'test@example.test', displayName: 'Member' }),
  ).rejects.toMatchObject({ code: 'network_error' });
  await vi.advanceTimersByTimeAsync(10_000);
  await rejected;
  expect(vi.getTimerCount()).toBe(0);
});
