import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { refreshProfileSummaries } from '../profile/profileRefresh';
import type { ProfileSummary } from '../profile/gatewayProfileNames';
import { useChannelAuthorSummaries } from './useChannelAuthorNames';
import type { ChannelMessage } from './channelMessages';
const session = {
  accessToken: 'test',
  tokenType: 'Bearer' as const,
  accessTokenExpiresAt: '2099-01-01T00:00:00Z',
  sessionExpiresAt: '2099-01-08T00:00:00Z',
  identity: { userId: 'ana', sessionId: 'login', isStaff: false },
};
const message = (authorId: string): ChannelMessage => ({
  id: authorId,
  authorId,
  own: authorId === 'ana',
  serverId: 'server',
  channelId: 'chat',
  clientMessageId: authorId,
  sequence: 1,
  content: 'Hello',
  createdAt: '2026-01-01T00:00:00Z',
});
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});
it('shares own/remote author results across repeated messages and older history, and refreshes null/missing profiles', async () => {
  const reader = vi.fn().mockResolvedValue(
    new Map([
      ['ana', { displayName: 'Ana', avatarUrl: 'https://images.test/ana.png' }],
      ['bruno', { displayName: 'Bruno', avatarUrl: null }],
    ]),
  );
  const view = renderHook(
    ({ messages }) =>
      useChannelAuthorSummaries('server', 'chat', messages, reader),
    {
      initialProps: {
        messages: [
          message('ana'),
          message('bruno'),
          message('bruno'),
          message('unknown'),
        ],
      },
    },
  );
  await waitFor(() => expect(view.result.current.size).toBe(2));
  expect(reader.mock.calls[0][0]).toEqual(['ana', 'bruno', 'unknown']);
  view.rerender({
    messages: [
      message('bruno'),
      message('ana'),
      message('unknown'),
      message('ana'),
    ],
  });
  expect(reader).toHaveBeenCalledTimes(1);
  reader.mockResolvedValue(
    new Map([['ana', { displayName: 'Ana nueva', avatarUrl: null }]]),
  );
  await act(async () => {
    refreshProfileSummaries();
    refreshProfileSummaries();
  });
  await waitFor(() =>
    expect(view.result.current.get('ana')?.displayName).toBe('Ana nueva'),
  );
  expect(view.result.current.get('ana')?.avatarUrl).toBeNull();
  expect(view.result.current.has('bruno')).toBe(false);
  expect(reader).toHaveBeenCalledTimes(2);
  view.rerender({
    messages: [message('ana'), message('bruno'), message('new')],
  });
  await waitFor(() => expect(reader).toHaveBeenCalledTimes(3));
  expect(reader.mock.calls[2][0]).toEqual(['new']);
});
it('rejects late results after channel replacement and logout and preserves results after failed refresh', async () => {
  let finish!: (profiles: ReadonlyMap<string, ProfileSummary>) => void;
  const reader = vi.fn().mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const view = renderHook(
    ({ channel }) =>
      useChannelAuthorSummaries('server', channel, [message('ana')], reader),
    { initialProps: { channel: 'old' } },
  );
  const old = finish;
  view.rerender({ channel: 'new' });
  await act(async () => {
    old(new Map([['ana', { displayName: 'Obsolete', avatarUrl: null }]]));
  });
  expect(view.result.current.size).toBe(0);
  await act(async () => {
    finish(new Map([['ana', { displayName: 'Current', avatarUrl: null }]]));
  });
  expect(view.result.current.get('ana')?.displayName).toBe('Current');
  reader.mockRejectedValue(new Error('Offline'));
  await act(async () => {
    refreshProfileSummaries();
  });
  expect(view.result.current.get('ana')?.displayName).toBe('Current');
  await act(async () => {
    clearActiveSession();
  });
  expect(view.result.current.size).toBe(0);
});

it('coalesces focus refreshes in flight but supersedes them after a committed profile edit', async () => {
  const reader = vi
    .fn()
    .mockResolvedValue(
      new Map([['ana', { displayName: 'Ana', avatarUrl: null }]]),
    );
  const view = renderHook(() =>
    useChannelAuthorSummaries('server', 'chat', [message('ana')], reader),
  );
  await waitFor(() =>
    expect(view.result.current.get('ana')?.displayName).toBe('Ana'),
  );
  let obsolete!: (profiles: ReadonlyMap<string, ProfileSummary>) => void;
  reader.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        obsolete = resolve;
      }),
  );
  await act(async () => refreshProfileSummaries());
  expect(reader).toHaveBeenCalledTimes(2);
  await act(async () => refreshProfileSummaries());
  expect(reader).toHaveBeenCalledTimes(2);
  reader.mockResolvedValueOnce(
    new Map([
      [
        'ana',
        { displayName: 'Saved', avatarUrl: 'https://images.test/saved.png' },
      ],
    ]),
  );
  await act(async () => refreshProfileSummaries(true));
  expect(reader).toHaveBeenCalledTimes(3);
  expect(reader.mock.calls[1][1].aborted).toBe(true);
  expect(view.result.current.get('ana')?.displayName).toBe('Saved');
  await act(async () =>
    obsolete(new Map([['ana', { displayName: 'Stale', avatarUrl: null }]])),
  );
  expect(view.result.current.get('ana')?.displayName).toBe('Saved');
});
