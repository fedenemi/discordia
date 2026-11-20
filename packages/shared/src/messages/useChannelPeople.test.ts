import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import type { ProfileSummariesReader } from '../profile/gatewayProfileNames';
import { deferred } from '../roles/testFixtures';
import { session, serverId } from './messageSearch.testFixtures';
import {
  MentionOptionsError,
  type MentionOptionPage,
  type MentionOptionsReader,
} from './mentionOptions';
import { groupChannelPeople, useChannelPeople } from './useChannelPeople';

const channelId = '20000000-0000-4000-8000-000000000001';
const otherChannel = '20000000-0000-4000-8000-000000000002';
const ana = '30000000-0000-4000-8000-000000000001';
const beto = '30000000-0000-4000-8000-000000000002';
const caro = '30000000-0000-4000-8000-000000000003';

function page(ids: string[], nextCursor: string | null): MentionOptionPage {
  return {
    options: ids.map((targetId) => ({ kind: 'user', targetId })),
    nextCursor,
    canMentionEveryone: false,
  };
}

const profiles: ProfileSummariesReader = async (ids) =>
  new Map(
    ids
      .filter((id) => id !== caro)
      .map((id) => [
        id,
        {
          displayName: id === ana ? 'Ana' : 'Beto',
          avatarUrl: id === ana ? 'https://cdn.test/ana.png' : null,
        },
      ]),
  );

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

it('lists people with profiles and loads further pages on demand', async () => {
  const reader = vi.fn<MentionOptionsReader>(async (request) =>
    request.cursor ? page([beto, caro], null) : page([ana, beto], 'next'),
  );
  const hook = renderHook(() =>
    useChannelPeople(serverId, channelId, reader, profiles),
  );
  expect(hook.result.current.status).toBe('loading');
  await waitFor(() => expect(hook.result.current.status).toBe('ready'));
  expect(hook.result.current.people).toEqual([
    { userId: ana, name: 'Ana', avatarUrl: 'https://cdn.test/ana.png' },
    { userId: beto, name: 'Beto', avatarUrl: null },
  ]);
  expect(reader.mock.calls[0][0]).toMatchObject({ kind: 'user', limit: 50 });
  expect(hook.result.current.hasMore).toBe(true);

  await act(() => hook.result.current.loadMore());
  // A person repeated across pages appears once; a missing profile falls back.
  expect(hook.result.current.people.map((person) => person.name)).toEqual([
    'Ana',
    'Beto',
    'Usuario',
  ]);
  expect(reader.mock.calls[1][0].cursor).toBe('next');
  expect(hook.result.current.hasMore).toBe(false);
  await act(() => hook.result.current.loadMore());
  expect(reader).toHaveBeenCalledTimes(2);
});

it('reports a refusal as unavailable and other failures as retryable', async () => {
  const refused: MentionOptionsReader = async () => {
    throw new MentionOptionsError('forbidden');
  };
  const first = renderHook(() =>
    useChannelPeople(serverId, channelId, refused, profiles),
  );
  await waitFor(() => expect(first.result.current.status).toBe('unavailable'));

  let fail = true;
  const flaky = vi.fn<MentionOptionsReader>(async () => {
    if (fail) throw new MentionOptionsError('unavailable');
    return page([ana], null);
  });
  const second = renderHook(() =>
    useChannelPeople(serverId, channelId, flaky, profiles),
  );
  await waitFor(() => expect(second.result.current.status).toBe('error'));
  fail = false;
  act(() => second.result.current.retry());
  await waitFor(() => expect(second.result.current.status).toBe('ready'));
  expect(second.result.current.people).toHaveLength(1);
});

it('keeps the list when profiles or a later page fail', async () => {
  let failNext = true;
  const reader = vi.fn<MentionOptionsReader>(async (request) => {
    if (!request.cursor) return page([ana], 'next');
    if (failNext) throw new MentionOptionsError('unavailable');
    return page([beto], null);
  });
  const broken: ProfileSummariesReader = async () => {
    throw new Error('profiles down');
  };
  const hook = renderHook(() =>
    useChannelPeople(serverId, channelId, reader, broken),
  );
  await waitFor(() => expect(hook.result.current.status).toBe('ready'));
  expect(hook.result.current.people[0].name).toBe('Usuario');

  await act(() => hook.result.current.loadMore());
  expect(hook.result.current.people).toHaveLength(1);
  expect(hook.result.current.hasMore).toBe(true);
  expect(hook.result.current.loadingMore).toBe(false);
  failNext = false;
  await act(() => hook.result.current.loadMore());
  expect(hook.result.current.people).toHaveLength(2);
});

it('starts over on a channel change and ignores the late answer', async () => {
  const slow = deferred<MentionOptionPage>();
  const signals: AbortSignal[] = [];
  const reader = vi.fn<MentionOptionsReader>(async (request) => {
    signals.push(request.signal);
    return request.channelId === channelId ? slow.promise : page([beto], null);
  });
  const hook = renderHook(
    ({ channel }) => useChannelPeople(serverId, channel, reader),
    { initialProps: { channel: channelId } },
  );
  hook.rerender({ channel: otherChannel });
  expect(signals[0].aborted).toBe(true);
  await waitFor(() => expect(hook.result.current.status).toBe('ready'));
  await act(async () => slow.resolve(page([ana], null)));
  expect(hook.result.current.people.map((person) => person.userId)).toEqual([
    beto,
  ]);
});

it('does not read without a session', async () => {
  clearActiveSession();
  const reader = vi.fn<MentionOptionsReader>(async () => page([ana], null));
  const hook = renderHook(() => useChannelPeople(serverId, channelId, reader));
  expect(hook.result.current.status).toBe('loading');
  expect(reader).not.toHaveBeenCalled();
});

it('reads nothing while disabled', () => {
  const reader = vi.fn<MentionOptionsReader>(async () => page([ana], null));
  const hook = renderHook(() =>
    useChannelPeople(serverId, '', reader, profiles, false),
  );
  expect(hook.result.current.status).toBe('unavailable');
  expect(reader).not.toHaveBeenCalled();
});

it('groups people by presence and keeps unknown apart from offline', () => {
  const people = [ana, beto, caro].map((userId) => ({
    userId,
    name: userId,
    avatarUrl: null,
  }));
  expect(groupChannelPeople(people, new Map())).toEqual([
    { key: 'unknown', title: 'Sin datos de actividad', people },
  ]);
  const groups = groupChannelPeople(
    people,
    new Map([
      [ana, 'offline'],
      [beto, 'idle'],
    ]),
  );
  expect(groups.map((group) => [group.key, group.people.length])).toEqual([
    ['online', 1],
    ['offline', 1],
    ['unknown', 1],
  ]);
  expect(groups[0].title).toBe('En línea');
});
