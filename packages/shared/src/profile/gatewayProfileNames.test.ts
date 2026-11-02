import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  createGatewayProfileNamesReader,
  createGatewayProfileSummariesReader,
} from './gatewayProfileNames';

const id = (index: number) =>
  `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const session = {
  accessToken: 'test-access',
  tokenType: 'Bearer' as const,
  accessTokenExpiresAt: '2099-01-01T00:00:00Z',
  sessionExpiresAt: '2099-01-08T00:00:00Z',
  identity: { userId: id(1), sessionId: id(2), isStaff: false },
};
const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

beforeEach(() => setActiveSession(session));
afterEach(() => {
  clearActiveSession();
  vi.useRealTimers();
});

describe('bounded profile-name lookup', () => {
  it('joins by user ID, omits unknown profiles, and sends one unique ID per batch', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      response([
        { user_id: id(2), name: 'Bruno' },
        { user_id: id(1), name: 'Ana' },
      ]),
    );
    const names = await createGatewayProfileNamesReader(
      'https://gateway.test/',
      fetcher,
    )([id(1), id(2), id(1), id(3)], new AbortController().signal);
    expect(names.get(id(1))).toBe('Ana');
    expect(names.get(id(2))).toBe('Bruno');
    expect(names.has(id(3))).toBe(false);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe('https://gateway.test/api/v1/users/profile-names');
    expect(init.headers.Authorization).toBe('Bearer test-access');
    expect(JSON.parse(init.body).user_ids).toEqual([id(1), id(2), id(3)]);
  });

  it('splits 51 distinct IDs into two bounded requests and does not query an empty roster', async () => {
    const fetcher = vi.fn().mockImplementation(async (_url, init) =>
      response(
        JSON.parse(init.body).user_ids.map((user_id: string) => ({
          user_id,
          name: 'Nombre',
        })),
      ),
    );
    const reader = createGatewayProfileNamesReader(
      'https://gateway.test',
      fetcher,
    );
    expect(await reader([], new AbortController().signal)).toEqual(new Map());
    const names = await reader(
      Array.from({ length: 51 }, (_, index) => id(index)),
      new AbortController().signal,
    );
    expect(names.size).toBe(51);
    expect(
      fetcher.mock.calls.map(
        ([, init]) => JSON.parse(init.body).user_ids.length,
      ),
    ).toEqual([50, 1]);
  });

  it.each([
    [{ user_id: id(9), name: 'Unrequested' }],
    [
      { user_id: id(1), name: 'Ana' },
      { user_id: id(1), name: 'Other' },
    ],
    [{ user_id: id(1), name: '' }],
    { name: 'Invalid shape' },
  ])('rejects unexpected or ambiguous names: %j', async (body) => {
    const fetcher = vi.fn().mockResolvedValue(response(body));
    await expect(
      createGatewayProfileNamesReader('https://gateway.test', fetcher)(
        [id(1)],
        new AbortController().signal,
      ),
    ).rejects.toThrow();
  });

  it('does not query with a missing session, invalid ID, or cancelled operation', async () => {
    const fetcher = vi.fn();
    const reader = createGatewayProfileNamesReader(
      'https://gateway.test',
      fetcher,
    );
    await expect(
      reader(['not-a-user-id'], new AbortController().signal),
    ).rejects.toThrow();
    const controller = new AbortController();
    controller.abort();
    await expect(reader([id(1)], controller.signal)).rejects.toThrow();
    clearActiveSession();
    await expect(
      reader([id(1)], new AbortController().signal),
    ).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('aborts a stalled HTTP call after ten seconds', async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) =>
          init?.signal?.addEventListener('abort', () =>
            reject(new Error('Cancelled')),
          ),
        ),
    );
    const result = createGatewayProfileNamesReader(
      'https://gateway.test',
      fetcher,
    )([id(1)], new AbortController().signal);
    const rejected = expect(result).rejects.toThrow('Cancelled');
    await vi.advanceTimersByTimeAsync(10_000);
    await rejected;
  });
});

describe('profile summaries', () => {
  it('reads avatars and tolerates an older backend without the additive field', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      response([
        { user_id: id(1), name: 'Ana', avatar: 'https://images.test/ana.png' },
        { user_id: id(2), name: 'Bruno' },
      ]),
    );
    const profiles = await createGatewayProfileSummariesReader(
      'https://gateway.test',
      fetcher,
    )([id(1), id(2)], new AbortController().signal);
    expect(profiles.get(id(1))).toEqual({
      displayName: 'Ana',
      avatarUrl: 'https://images.test/ana.png',
    });
    expect(profiles.get(id(2))?.avatarUrl).toBeNull();
  });
  it('rejects malformed avatar fields', async () => {
    const reader = createGatewayProfileSummariesReader(
      'https://gateway.test',
      vi
        .fn()
        .mockResolvedValue(
          response([{ user_id: id(1), name: 'Ana', avatar: 12 }]),
        ),
    );
    await expect(
      reader([id(1)], new AbortController().signal),
    ).rejects.toThrow();
  });
  it('fences replacement logins between batches without requesting as the next user', async () => {
    const fetcher = vi.fn().mockImplementation(async () => {
      setActiveSession({
        ...session,
        identity: { ...session.identity, sessionId: id(99) },
      });
      return response([]);
    });
    await expect(
      createGatewayProfileSummariesReader('https://gateway.test', fetcher)(
        Array.from({ length: 51 }, (_, i) => id(i)),
        new AbortController().signal,
      ),
    ).rejects.toThrow('Session unavailable');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('permits token rotation within the same login across batches', async () => {
    const fetcher = vi.fn().mockImplementation(async () => {
      setActiveSession({ ...session, accessToken: 'renewed-token' });
      return response([]);
    });
    await createGatewayProfileSummariesReader('https://gateway.test', fetcher)(
      Array.from({ length: 51 }, (_, i) => id(i)),
      new AbortController().signal,
    );
    expect(fetcher.mock.calls[1][1].headers.Authorization).toBe(
      'Bearer renewed-token',
    );
  });
});

it('uses the same bounded reader for additive member status without a duplicate request', async () => {
  const fetcher = vi.fn().mockResolvedValue(
    response([
      {
        user_id: id(1),
        name: 'Ana',
        avatar: null,
        custom_status: 'Studying',
      },
    ]),
  );
  const reader = createGatewayProfileNamesReader(
    'https://gateway.test',
    fetcher,
  );
  const result = await reader.readSummaries!(
    [id(1)],
    new AbortController().signal,
  );
  expect(result.get(id(1))?.customStatus).toBe('Studying');
  expect(fetcher).toHaveBeenCalledOnce();
});

it.each([null, false, '😀'.repeat(65), 'bad\0text'])(
  'rejects invalid summary status %s',
  async (custom_status) => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        response([{ user_id: id(1), name: 'Ana', custom_status }]),
      );
    await expect(
      createGatewayProfileSummariesReader('https://gateway.test', fetcher)(
        [id(1)],
        new AbortController().signal,
      ),
    ).rejects.toThrow();
  },
);
