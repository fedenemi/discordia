import { createElement, type PropsWithChildren } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { ActionToastProvider, useActionToasts } from '../feedback/actionToasts';
import {
  hasNewNotificationMention,
  hasPendingChannelMention,
  hasPendingServerMention,
  parseNotificationMentionState,
} from './notificationMentions';
import { createGatewayUnreadAdapter } from './gatewayUnreadAdapter';
import {
  NotificationSessionProvider,
  useNotificationSession,
} from './notificationSession';
import {
  channelId,
  liveHarness,
  serverId,
  session,
} from './unreadLive.test-support';
import { settle } from './notificationSession.test-support';
import type { ServerUnreadSnapshot } from './unread';

beforeEach(() => {
  setActiveSession(session);
});
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.useRealTimers();
});
const membership = session.identity.sessionId;
function snapshot(
  sequence = '0',
  muted = false,
  membershipId = membership,
): ServerUnreadSnapshot {
  return {
    serverId,
    hasUnread: true,
    unreadChannelIds: [channelId],
    mentionState: {
      membershipId,
      channelSequences: sequence === '0' ? {} : { [channelId]: sequence },
    },
    alertState: {
      membershipId,
      serverMuted: muted,
      mutedChannelIds: [],
      channelSequences: { [channelId]: '9' },
    },
  };
}

it('keeps canonical decimal sequences beyond Number precision and derives booleans without counts', () => {
  const value = {
    membership_id: membership,
    channel_sequences: { [channelId]: '9223372036854775807' },
  };
  const state = parseNotificationMentionState(value, [channelId]);
  expect(state?.channelSequences[channelId]).toBe('9223372036854775807');
  const next = { ...snapshot(), mentionState: state };
  expect(hasPendingChannelMention(next, channelId)).toBe(true);
  expect(hasPendingServerMention(next)).toBe(true);
  expect(hasPendingServerMention(snapshot())).toBe(false);
  expect(
    hasNewNotificationMention(
      snapshot('9007199254740992'),
      snapshot('9007199254740993'),
    ),
  ).toBe(true);
});
it.each([
  null,
  { membership_id: 'bad', channel_sequences: {} },
  { membership_id: membership, channel_sequences: { [channelId]: '01' } },
  { membership_id: membership, channel_sequences: { [channelId]: '0' } },
  { membership_id: membership, channel_sequences: { [channelId]: 7 } },
  {
    membership_id: membership,
    channel_sequences: { [channelId]: '9223372036854775808' },
  },
  { membership_id: membership, channel_sequences: { bad: '1' } },
])('rejects malformed mention metadata %j', (value) =>
  expect(() => parseNotificationMentionState(value, [channelId])).toThrow(),
);

it('rejects invisible channel entries and mismatching membership, accepts an absent legacy field', () => {
  const value = {
    membership_id: membership,
    channel_sequences: { [channelId]: '1' },
  };
  expect(() => parseNotificationMentionState(value, [])).toThrow();
  expect(() =>
    parseNotificationMentionState(value, [channelId], {
      ...snapshot().alertState!,
      membershipId: channelId,
    }),
  ).toThrow();
  expect(parseNotificationMentionState(undefined, [])).toBeUndefined();
  const many = Object.fromEntries(
    Array.from({ length: 10001 }, (_, i) => [
      `11000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      '1',
    ]),
  );
  expect(() =>
    parseNotificationMentionState(
      { membership_id: membership, channel_sequences: many },
      Object.keys(many),
    ),
  ).toThrow();
});
it('ignores duplicates, lower high-waters, initial observations, rejoin, mute and unmute backlog', () => {
  expect(hasNewNotificationMention(undefined, snapshot('7'))).toBe(false);
  expect(hasNewNotificationMention(snapshot('7'), snapshot('7'))).toBe(false);
  expect(hasNewNotificationMention(snapshot('7'), snapshot('6'))).toBe(false);
  expect(
    hasNewNotificationMention(snapshot('7'), snapshot('8', false, channelId)),
  ).toBe(false);
  expect(hasNewNotificationMention(snapshot('7'), snapshot('8', true))).toBe(
    false,
  );
  expect(hasNewNotificationMention(snapshot('7', true), snapshot('8'))).toBe(
    false,
  );
  expect(hasPendingChannelMention(snapshot('8', true), channelId)).toBe(true);
  expect(hasNewNotificationMention(snapshot(), snapshot('1'))).toBe(true);
});

it('requests both optional snapshot contracts, normalizes mentions and preserves legacy unread', async () => {
  const bodies = [
    {
      server_id: serverId,
      has_unread: true,
      unread_channel_ids: [channelId],
      mention_state: {
        membership_id: membership,
        channel_sequences: { [channelId]: '9007199254740993' },
      },
    },
    { server_id: serverId, has_unread: true, unread_channel_ids: [channelId] },
  ];
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json(bodies.shift()),
  );
  const adapter = createGatewayUnreadAdapter({
    apiBaseUrl: 'https://gateway.test',
    fetch: fetcher,
  });
  const first = await adapter.readServer(
    serverId,
    new AbortController().signal,
  );
  expect(first.mentionState?.channelSequences[channelId]).toBe(
    '9007199254740993',
  );
  const url = new URL(fetcher.mock.calls[0][0] as string);
  expect(url.searchParams.get('include_alert_state')).toBe('true');
  expect(url.searchParams.get('include_mentions')).toBe('true');
  const legacy = await adapter.readServer(
    serverId,
    new AbortController().signal,
  );
  expect(legacy.hasUnread).toBe(true);
  expect(legacy.mentionState).toBeUndefined();
});

it('prioritizes mention notices on live snapshots and keeps read/recovery/membership baselines silent', async () => {
  vi.useFakeTimers();
  const live = liveHarness();
  let next = snapshot();
  const adapter = { readServer: vi.fn(async () => next) };
  function wrapper({ children }: PropsWithChildren) {
    return createElement(ActionToastProvider, {
      children: createElement(NotificationSessionProvider, {
        adapter,
        liveAdapter: live.adapter,
        children,
      }),
    });
  }
  const hook = renderHook(
    () => ({ owner: useNotificationSession(), toasts: useActionToasts() }),
    { wrapper },
  );
  await settle(() => hook.result.current.owner.retainScopes([serverId]));
  await settle(() => {
    live.ready();
    live.heartbeat();
  });
  expect(hook.result.current.toasts?.items).toEqual([]);
  next = snapshot('8');
  next = {
    ...next,
    alertState: {
      ...next.alertState!,
      channelSequences: { [channelId]: '10' },
    },
  };
  await settle(() => live.invalidate('1'));
  expect(hook.result.current.toasts?.items).toHaveLength(1);
  expect(hook.result.current.toasts?.items[0].source).toBe(
    'notification-mention',
  );
  act(() =>
    hook.result.current.toasts?.dismiss(hook.result.current.toasts.items[0].id),
  );
  await settle(() => live.invalidate('2'));
  expect(hook.result.current.toasts?.items).toHaveLength(0);
  next = snapshot('9', true);
  await settle(() => live.invalidate('3'));
  expect(
    hasPendingServerMention(hook.result.current.owner.snapshots[serverId]),
  ).toBe(true);
  expect(hook.result.current.toasts?.items).toHaveLength(0);
  next = snapshot('10');
  await settle(() => live.recover('4', 'queue_reset'));
  expect(hook.result.current.toasts?.items).toHaveLength(0);
  next = snapshot('11', false, channelId);
  await settle(() => live.invalidate('5'));
  expect(hook.result.current.toasts?.items).toHaveLength(0);
  next = snapshot('0', false, channelId);
  await settle(() => hook.result.current.owner.invalidate(serverId));
  expect(
    hasPendingServerMention(hook.result.current.owner.snapshots[serverId]),
  ).toBe(false);
  act(() => clearActiveSession());
  expect(hook.result.current.owner.snapshots).toEqual({});
});
