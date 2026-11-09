import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { session, serverId } from './messageSearch.testFixtures';
import { deferred } from '../roles/testFixtures';
import { createGatewayMentionOptionsReader } from './gatewayMentionOptions';
import {
  MentionOptionsError,
  parseMentionOptions,
  type MentionOptionPage,
} from './mentionOptions';
import { useMentionOptions } from './useMentionOptions';
import {
  mentionUserPage,
  mentionUserId as id,
  mentionUser as user,
  mentionRolePage,
  mentionNames,
} from './mentions.testFixtures';

const channelId = '20000000-0000-4000-8000-000000000002';
const request = () => ({
  serverId,
  channelId,
  kind: 'user' as const,
  signal: new AbortController().signal,
});
const wire = () => ({
  options: [{ kind: 'user', target_id: id }],
  next_cursor: null,
  can_mention_everyone: false,
});
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.useRealTimers();
});

it('uses the real Gateway path, opaque query and current bearer without identity claims', async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(wire()));
  const read = createGatewayMentionOptionsReader(
    'https://gateway.test/api/v1',
    fetcher,
  );
  expect(await read({ ...request(), cursor: 'opaque+/=' })).toEqual(
    mentionUserPage,
  );
  const [address, options] = fetcher.mock.calls[0] as unknown as [
    string,
    RequestInit,
  ];
  const url = new URL(address);
  expect(url.pathname).toBe(
    `/api/v1/servers/${serverId}/channels/${channelId}/mention-options`,
  );
  expect(url.searchParams.get('cursor')).toBe('opaque+/=');
  expect(options.headers).toEqual({
    Accept: 'application/json',
    Authorization: `Bearer ${session.accessToken}`,
  });
  expect(options.cache).toBe('no-store');
});

it.each([
  {},
  { ...wire(), options: [{ kind: 'role', target_id: id, name: 'R' }] },
  { ...wire(), options: [...wire().options, ...wire().options] },
  { ...wire(), next_cursor: '' },
  { ...wire(), can_mention_everyone: 'true' },
])('rejects malformed success %j', (value) =>
  expect(() => parseMentionOptions(value, request())).toThrow(
    MentionOptionsError,
  ),
);
it.each([
  [401, 'session_expired'],
  [404, 'forbidden'],
  [422, 'invalid'],
  [503, 'unavailable'],
])('maps status %s without upstream bodies', async (status, code) => {
  const read = createGatewayMentionOptionsReader(
    'https://gateway.test',
    vi.fn(
      async () =>
        new Response('private provider error', { status: status as number }),
    ),
  );
  await expect(read(request())).rejects.toMatchObject({ code });
});

it('rejects an aborted request and an in-flight response belonging to another login', async () => {
  const controller = new AbortController();
  controller.abort();
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(wire()));
  const read = createGatewayMentionOptionsReader(
    'https://gateway.test',
    fetcher,
  );
  await expect(
    read({ ...request(), signal: controller.signal }),
  ).rejects.toMatchObject({ code: 'unavailable' });
  expect(fetcher).not.toHaveBeenCalled();
  const response = deferred<Response>();
  fetcher.mockReturnValueOnce(response.promise);
  const pending = expect(read(request())).rejects.toMatchObject({
    code: 'session_expired',
  });
  setActiveSession({
    ...session,
    identity: { ...session.identity, sessionId: 'other-login' },
  });
  response.resolve(Response.json(wire()));
  await pending;
});

it('paginates, filters loaded names, exposes partial results and retries a failed continuation', async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce({ ...mentionUserPage, nextCursor: 'next' })
    .mockRejectedValueOnce(new MentionOptionsError('unavailable'))
    .mockResolvedValueOnce({
      options: [],
      nextCursor: null,
      canMentionEveryone: false,
    });
  const profiles = vi.fn(async () => mentionNames);
  const hook = renderHook(() =>
    useMentionOptions(serverId, channelId, 'user', read, profiles),
  );
  await waitFor(() => expect(hook.result.current.loaded).toBe(true));
  expect(hook.result.current.options[0].label).toBe('Lucía 🚀');
  expect(hook.result.current.filterIsPartial).toBe(true);
  act(() => hook.result.current.setQuery('LUCÍA'));
  expect(hook.result.current.options).toHaveLength(1);
  await act(() => hook.result.current.loadMore());
  expect(hook.result.current.error?.code).toBe('unavailable');
  expect(hook.result.current.options).toHaveLength(1);
  await act(() => hook.result.current.retry());
  expect(read.mock.calls[2][0].cursor).toBe('next');
  expect(hook.result.current.hasMore).toBe(false);
});

it('retains UUID options when names fail and masks retired channel/session data', async () => {
  const pending = deferred<MentionOptionPage>();
  const signals: AbortSignal[] = [];
  const read = vi.fn(async (request) => {
    signals.push(request.signal);
    return request.channelId === channelId ? pending.promise : mentionUserPage;
  });
  const profiles = vi.fn(async () => {
    throw new Error('unavailable');
  });
  const hook = renderHook(
    ({ channel }) =>
      useMentionOptions(serverId, channel, 'user', read, profiles),
    { initialProps: { channel: channelId } },
  );
  hook.rerender({ channel: id });
  await waitFor(() => expect(hook.result.current.loaded).toBe(true));
  expect(signals[0].aborted).toBe(true);
  expect(hook.result.current.namesUnavailable).toBe(true);
  expect(hook.result.current.options[0].label).toBe(id);
  await act(async () =>
    pending.resolve({
      options: [{ ...user, targetId: serverId }],
      nextCursor: null,
      canMentionEveryone: false,
    }),
  );
  expect(hook.result.current.options[0].targetId).toBe(id);
  act(() => clearActiveSession());
  expect(hook.result.current.options).toEqual([]);
});

it('clears prior role options after an authoritative permission loss', async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce({ ...mentionRolePage, nextCursor: 'next' })
    .mockResolvedValueOnce({
      options: [],
      nextCursor: null,
      canMentionEveryone: false,
    });
  const hook = renderHook(() =>
    useMentionOptions(serverId, channelId, 'role', read),
  );
  await waitFor(() => expect(hook.result.current.loaded).toBe(true));
  await act(() => hook.result.current.loadMore());
  expect(hook.result.current.options).toEqual([]);
  expect(hook.result.current.canMentionEveryone).toBe(false);
});
