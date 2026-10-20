import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { deferred, otherServerId } from '../roles/testFixtures';
import { createGatewayMessageSearchReader } from './gatewayMessageSearch';
import {
  MessageSearchError,
  normalizeMessageSearch,
  type MessageSearchPage,
  type MessageSearchReader,
} from './messageSearch';
import { parseMessageSearchPage } from './messageSearchWire';
import { useServerMessageSearch } from './useServerMessageSearch';
import {
  authorId,
  item,
  serverId,
  session,
  wireItem,
} from './messageSearch.testFixtures';

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.useRealTimers();
});
const request = () => ({
  serverId,
  text: 'Hola',
  signal: new AbortController().signal,
});
const wirePage = (
  items: unknown[] = [wireItem],
  cursor: string | null = null,
) => ({ items, has_more: cursor !== null, next_cursor: cursor });

describe('message search criteria and transport', () => {
  it('normalizes all three filter modes and counts Unicode code points', () => {
    expect(normalizeMessageSearch(' Hola ', '')).toEqual({ text: 'Hola' });
    expect(normalizeMessageSearch('  ', authorId.toUpperCase())).toEqual({
      authorId,
    });
    expect(normalizeMessageSearch('Hola', authorId)).toEqual({
      text: 'Hola',
      authorId,
    });
    expect(normalizeMessageSearch('😀'.repeat(200), '')).toEqual({
      text: '😀'.repeat(200),
    });
    for (const [text, author] of [
      [' ', ''],
      ['x'.repeat(201), ''],
      ['', 'invalid'],
    ])
      expect(() => normalizeMessageSearch(text, author)).toThrow(
        MessageSearchError,
      );
  });
  it('encodes literal text, author and opaque cursor and uses the current bearer', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(wirePage())));
    const read = createGatewayMessageSearchReader(
      'https://gateway.invalid',
      fetcher,
    );
    const result = await read({
      ...request(),
      text: ' [hola]? &+ ',
      authorId,
      cursor: 'opaque+/=',
      limit: 50,
    });
    const [url, options] = fetcher.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(new URL(url).searchParams.get('q')).toBe('[hola]? &+');
    expect(new URL(url).searchParams.get('author_id')).toBe(authorId);
    expect(new URL(url).searchParams.get('cursor')).toBe('opaque+/=');
    expect(options.headers).toMatchObject({
      Authorization: `Bearer ${session.accessToken}`,
    });
    expect(result.items[0]).toEqual(item);
    expect(result.items[0]).not.toHaveProperty('clientMessageId');
    setActiveSession({ ...session, accessToken: 'renewed-test-only' });
    await read({ ...request(), text: undefined, authorId });
    expect(
      new URL(
        (fetcher.mock.calls[1] as unknown as [string])[0],
      ).searchParams.has('q'),
    ).toBe(false);
  });
  it.each([
    [401, 'session_expired'],
    [403, 'forbidden'],
    [422, 'invalid'],
    [503, 'unavailable'],
    [500, 'unavailable'],
  ] as const)('maps HTTP %s safely', async (status, code) => {
    const read = createGatewayMessageSearchReader(
      'https://gateway.invalid',
      vi.fn(async () => new Response('private upstream text', { status })),
    );
    await expect(read(request())).rejects.toMatchObject({ code });
  });
  it('rejects missing sessions and invalid transport inputs before fetching', async () => {
    const fetcher = vi.fn();
    const read = createGatewayMessageSearchReader(
      'https://gateway.invalid',
      fetcher,
    );
    for (const bad of [
      { serverId: 'bad' },
      { limit: 0 },
      { limit: 101 },
      { limit: 1.5 },
      { cursor: '' },
      { cursor: 'a'.repeat(2049) },
    ])
      expect(() => read({ ...request(), ...bad })).toThrow(MessageSearchError);
    clearActiveSession();
    await expect(read(request())).rejects.toMatchObject({
      code: 'session_expired',
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('bounds body reads and forwards cancellation, including an already aborted signal', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal;
    const fetcher = vi.fn(
      async (_url: string | URL | Request, options?: RequestInit) => {
        signal = options!.signal as AbortSignal;
        return {
          status: 200,
          json: () =>
            new Promise((_resolve, reject) =>
              signal.addEventListener('abort', () =>
                reject(new Error('aborted')),
              ),
            ),
        } as Response;
      },
    );
    const read = createGatewayMessageSearchReader(
      'https://gateway.invalid',
      fetcher,
    );
    const pending = read(request());
    const rejection = expect(pending).rejects.toMatchObject({
      code: 'unavailable',
    });
    await vi.advanceTimersByTimeAsync(20_000);
    await rejection;
    expect(signal!.aborted).toBe(true);
    const controller = new AbortController();
    controller.abort();
    const immediate = vi.fn(
      async (_url: string | URL | Request, options?: RequestInit) => {
        expect(options!.signal!.aborted).toBe(true);
        throw new Error('cancelled');
      },
    );
    await expect(
      createGatewayMessageSearchReader(
        'https://gateway.invalid',
        immediate,
      )({ ...request(), signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'unavailable' });
  });
});

describe('minimal search wire contract', () => {
  it('accepts empty, paginated and edited pages without history-only fields', () => {
    expect(parseMessageSearchPage(wirePage([], null), request())).toEqual({
      items: [],
      nextCursor: null,
    });
    expect(
      parseMessageSearchPage(wirePage([wireItem], 'opaque'), request())
        .nextCursor,
    ).toBe('opaque');
    const edited = {
      ...wireItem,
      revision: 2,
      edited_at: '2026-10-20T12:01:00+00:00',
    };
    expect(
      parseMessageSearchPage(wirePage([edited]), request()).items[0].revision,
    ).toBe(2);
  });
  it.each([
    { server_id: otherServerId },
    { id: 'bad' },
    { channel_id: 'bad' },
    { author_id: 'bad' },
    { content: null },
    { content: '' },
    { sequence: 0 },
    { sequence: 1.5 },
    { revision: -1 },
    { created_at: 'not a date' },
    { created_at: '2026-10-20' },
    { edited_at: 'bad' },
    { revision: 1 },
  ])('rejects malformed or cross-scope rows %j', (change) => {
    expect(() =>
      parseMessageSearchPage(
        wirePage([{ ...wireItem, ...change }] as (typeof wireItem)[]),
        request(),
      ),
    ).toThrow(MessageSearchError);
  });
  it('rejects invalid envelopes, metadata, duplicate IDs and wrong ordering', () => {
    for (const page of [
      null,
      {},
      { items: [], has_more: true, next_cursor: 'cursor' },
      { ...wirePage(), next_cursor: 'cursor' },
      { ...wirePage(), has_more: true },
      wirePage([wireItem, wireItem]),
      wirePage([
        { ...wireItem, id: '00000000-0000-4000-8000-000000000001' },
        wireItem,
      ]),
    ])
      expect(() => parseMessageSearchPage(page, request())).toThrow(
        MessageSearchError,
      );
    expect(() =>
      parseMessageSearchPage(wirePage(), {
        ...request(),
        authorId: otherServerId,
      }),
    ).toThrow(MessageSearchError);
    expect(() =>
      parseMessageSearchPage(wirePage([wireItem], 'same'), {
        ...request(),
        cursor: 'same',
      }),
    ).toThrow(MessageSearchError);
  });
});

describe('search state and lifecycle', () => {
  const setup = (
    reader: MessageSearchReader = vi.fn(async () => ({
      items: [item],
      nextCursor: null,
    })),
  ) => {
    const hook = renderHook(
      ({ server, visibility }) =>
        useServerMessageSearch(server, reader, visibility),
      { initialProps: { server: serverId, visibility: 'channels' } },
    );
    act(() => hook.result.current.setText(' Hola '));
    return { ...hook, reader };
  };
  it('separates idle, loading, successful empty results and invalid criteria', async () => {
    const pending = deferred<MessageSearchPage>();
    const { result, reader } = setup(
      vi.fn<MessageSearchReader>(() => pending.promise),
    );
    expect(result.current.loaded).toBe(false);
    let completion: Promise<void>;
    act(() => {
      completion = result.current.search();
    });
    expect(result.current.loading).toBe(true);
    await act(async () => {
      pending.resolve({ items: [], nextCursor: null });
      await completion;
    });
    expect(result.current.loaded).toBe(true);
    expect(result.current.items).toEqual([]);
    act(() => result.current.setText(''));
    await act(() => result.current.search());
    expect(result.current.error?.code).toBe('invalid');
    expect(reader).toHaveBeenCalledTimes(1);
  });
  it('paginates, deduplicates and retries the exact failed continuation', async () => {
    const reader = vi
      .fn<MessageSearchReader>()
      .mockResolvedValue({ items: [], nextCursor: null })
      .mockResolvedValueOnce({ items: [item], nextCursor: 'opaque' })
      .mockRejectedValueOnce(new MessageSearchError('unavailable'))
      .mockResolvedValueOnce({
        items: [item, { ...item, id: otherServerId }],
        nextCursor: null,
      });
    const { result } = setup(reader);
    await act(() => result.current.search());
    await act(async () => {
      await result.current.loadMore();
    });
    expect(result.current.items).toEqual([item]);
    expect(result.current.error?.code).toBe('unavailable');
    await act(() => result.current.retry());
    expect(reader.mock.calls[2][0]).toMatchObject({
      cursor: 'opaque',
      text: 'Hola',
      serverId,
    });
    expect(result.current.items).toHaveLength(2);
    await act(() => result.current.search());
    expect(reader.mock.calls[3][0].cursor).toBeUndefined();
  });
  it.each(['forbidden', 'session_expired', 'invalid'] as const)(
    'clears protected results on %s during pagination',
    async (code) => {
      const reader = vi
        .fn<MessageSearchReader>()
        .mockResolvedValueOnce({ items: [item], nextCursor: 'opaque' })
        .mockRejectedValueOnce(new MessageSearchError(code));
      const { result } = setup(reader);
      await act(() => result.current.search());
      await act(async () => {
        await result.current.loadMore();
      });
      expect(result.current.items).toEqual([]);
      expect(result.current.cursor).toBeNull();
      expect(result.current.failedCursor).toBeUndefined();
      expect(result.current.loaded).toBe(false);
    },
  );
  it.each([
    'filters',
    'server',
    'login',
    'logout',
    'visibility',
    'unmount',
  ] as const)('retires late responses on %s', async (change) => {
    const pending = deferred<MessageSearchPage>();
    const reader = vi.fn<MessageSearchReader>(() => pending.promise);
    const { result, rerender, unmount } = setup(reader);
    let completion: Promise<void>;
    act(() => {
      completion = result.current.search();
    });
    if (change === 'filters') act(() => result.current.setAuthorId(authorId));
    if (change === 'server')
      rerender({ server: otherServerId, visibility: 'channels' });
    if (change === 'visibility') rerender({ server: serverId, visibility: '' });
    if (change === 'login')
      act(() =>
        setActiveSession({
          ...session,
          identity: { ...session.identity, sessionId: 'new-login' },
        }),
      );
    if (change === 'logout') act(() => clearActiveSession());
    if (change === 'unmount') unmount();
    expect(reader.mock.calls[0][0].signal.aborted).toBe(true);
    await act(async () => {
      pending.resolve({ items: [item], nextCursor: null });
      await completion;
    });
    expect(result.current.items).toEqual([]);
  });
  it('keeps same-login token renewal and lets newer searches win', async () => {
    const old = deferred<MessageSearchPage>();
    const reader = vi
      .fn<MessageSearchReader>()
      .mockReturnValueOnce(old.promise)
      .mockResolvedValue({ items: [], nextCursor: null });
    const { result } = setup(reader);
    let completion: Promise<void>;
    act(() => {
      completion = result.current.search();
    });
    act(() => setActiveSession({ ...session, accessToken: 'new-token' }));
    expect(result.current.loading).toBe(true);
    act(() => result.current.setText('newer'));
    await act(() => result.current.search());
    await act(async () => {
      old.resolve({ items: [item], nextCursor: null });
      await completion;
    });
    expect(result.current.items).toEqual([]);
    expect(result.current.loaded).toBe(true);
    expect(result.current.text).toBe('newer');
  });
});
