import { createElement, type PropsWithChildren } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ActionToastProvider, useActionToasts } from '../feedback/actionToasts';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  NotificationSessionProvider,
  useNotificationSession,
} from './notificationSession';
import { useNotificationMutes } from './notificationMutes';
import {
  channelId,
  liveHarness,
  serverId,
  session,
} from './unreadLive.test-support';
import { settle } from './notificationSession.test-support';
import type { UnreadAdapter } from './unread';

beforeEach(() => {
  vi.useFakeTimers();
  setActiveSession(session);
});
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.useRealTimers();
});

function harness() {
  const live = liveHarness();
  let sequence = '7';
  let muted = false;
  let mode: 'all' | 'mentions' | 'none' = 'all';
  let foreground = true;
  const readServer = vi.fn<UnreadAdapter['readServer']>(async () => ({
    serverId,
    hasUnread: true,
    unreadChannelIds: [channelId],
    alertState: {
      preferences: { server: mode, channels: {} },
      membershipId: channelId,
      serverMuted: muted,
      mutedChannelIds: [],
      channelSequences: { [channelId]: sequence },
    },
  }));
  const setMute = vi.fn<NonNullable<UnreadAdapter['setMute']>>(
    async (_server, _channel, value) => {
      muted = value;
    },
  );
  const setPreference = vi.fn<NonNullable<UnreadAdapter['setPreference']>>(
    async (_server, _channel, value) => {
      mode = value ?? 'all';
    },
  );
  const adapter = { readServer, setMute, setPreference };
  function wrapper({ children }: PropsWithChildren) {
    return createElement(ActionToastProvider, {
      children: createElement(NotificationSessionProvider, {
        adapter,
        liveAdapter: live.adapter,
        canAlert: () => foreground,
        children,
      }),
    });
  }
  const hook = renderHook(
    () => ({
      owner: useNotificationSession(),
      notices: useActionToasts(),
      mutes: useNotificationMutes(serverId),
    }),
    { wrapper },
  );
  return {
    ...hook,
    live,
    readServer,
    setMute,
    setPreference,
    sequence: (value: string) => {
      sequence = value;
    },
    foreground: (value: boolean) => {
      foreground = value;
      hook.rerender();
    },
  };
}

it('presents only fresh live activity and suppresses muted activity, unmute backlog, and recovery', async () => {
  const h = harness();
  await settle(() => h.result.current.owner.retainScopes([serverId]));
  await settle(() => {
    h.live.ready();
    h.live.heartbeat();
  });
  expect(h.result.current.notices?.items).toHaveLength(0);
  h.sequence('8');
  await settle(() => h.live.invalidate('1'));
  expect(h.result.current.notices?.items).toHaveLength(1);
  act(() =>
    h.result.current.notices?.dismiss(h.result.current.notices.items[0].id),
  );
  await settle(() => {
    void h.result.current.mutes.setMuted(undefined, true);
  });
  expect(h.result.current.mutes.alertState?.serverMuted).toBe(true);
  h.sequence('9');
  await settle(() => h.live.invalidate('2'));
  expect(h.result.current.notices?.items).toHaveLength(0);
  await settle(() => {
    void h.result.current.mutes.setMuted(undefined, false);
  });
  h.sequence('10');
  await settle(() => h.live.invalidate('3'));
  expect(h.result.current.notices?.items).toHaveLength(1);
  act(() =>
    h.result.current.notices?.dismiss(h.result.current.notices.items[0].id),
  );
  h.sequence('11');
  await settle(() => h.live.recover('4', 'queue_reset'));
  expect(h.result.current.notices?.items).toHaveLength(0);
  expect(h.result.current.owner.snapshots[serverId].unreadChannelIds).toEqual([
    channelId,
  ]);
});

it('keeps the live connection across visibility callbacks and only alerts in foreground', async () => {
  const h = harness();
  await settle(() => h.result.current.owner.retainScopes([serverId]));
  await settle(() => {
    h.live.ready();
    h.live.heartbeat();
  });
  expect(h.live.adapter.connect).toHaveBeenCalledTimes(1);
  act(() => h.foreground(false));
  expect(h.live.adapter.connect).toHaveBeenCalledTimes(1);
  h.sequence('8');
  await settle(() => h.live.invalidate('1'));
  expect(h.result.current.notices?.items).toHaveLength(0);
  act(() => h.foreground(true));
  expect(h.live.adapter.connect).toHaveBeenCalledTimes(1);
  h.sequence('9');
  await settle(() => h.live.invalidate('2'));
  expect(h.result.current.notices?.items).toHaveLength(1);
});

it('keeps an uncertain write honest and permits retry without changing the confirmed preference', async () => {
  const h = harness();
  await settle(() => h.result.current.owner.retainScopes([serverId]));
  await settle(() => {
    h.live.ready();
    h.live.heartbeat();
  });
  h.setMute.mockRejectedValueOnce(new Error('network'));
  await settle(() => {
    void h.result.current.mutes.setMuted(undefined, true);
  });
  expect(h.result.current.mutes.error).toContain('No pudimos confirmar');
  expect(h.result.current.mutes.pending).toBe(false);
  expect(h.result.current.mutes.alertState?.serverMuted).toBe(false);
  await settle(() => {
    void h.result.current.mutes.setMuted(undefined, true);
  });
  expect(h.result.current.mutes.alertState?.serverMuted).toBe(true);
});

it('serializes mode writes with muting and waits for the authoritative reread', async () => {
  const h = harness();
  await settle(() => h.result.current.owner.retainScopes([serverId]));
  await settle(() => {
    h.live.ready();
    h.live.heartbeat();
  });
  let complete!: () => void;
  h.setPreference.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        complete = resolve;
      }),
  );
  act(() => {
    void h.result.current.mutes.setPreference(undefined, 'mentions');
    void h.result.current.mutes.setMuted(undefined, true);
  });
  expect(h.setPreference).toHaveBeenCalledTimes(1);
  expect(h.setMute).not.toHaveBeenCalled();
  expect(h.result.current.mutes.alertState?.preferences?.server).toBe('all');
  await settle(() => complete());
  await settle(() => {
    void h.result.current.mutes.setPreference(undefined, 'none');
  });
  expect(h.result.current.mutes.alertState?.preferences?.server).toBe('none');
});
it('reconciles uncertain preference writes without inventing a successful selection', async () => {
  const h = harness();
  await settle(() => h.result.current.owner.retainScopes([serverId]));
  await settle(() => {
    h.live.ready();
    h.live.heartbeat();
  });
  h.setPreference.mockRejectedValueOnce(new Error('lost acknowledgement'));
  const before = h.readServer.mock.calls.length;
  await settle(() => {
    void h.result.current.mutes.setPreference(undefined, 'none');
  });
  expect(h.result.current.mutes.error).toContain('No pudimos confirmar');
  expect(h.result.current.mutes.alertState?.preferences?.server).toBe('all');
  expect(h.readServer.mock.calls.length).toBeGreaterThan(before);
});

it('releases saving with uncertainty when the authoritative reread never completes', async () => {
  const h = harness();
  await settle(() => h.result.current.owner.retainScopes([serverId]));
  await settle(() => {
    h.live.ready();
    h.live.heartbeat();
  });
  h.readServer.mockImplementation(() => new Promise(() => {}));
  await settle(() => {
    void h.result.current.mutes.setMuted(undefined, true);
  });
  expect(h.result.current.mutes.pending).toBe(true);
  expect(h.result.current.mutes.alertState?.serverMuted).toBe(false);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
  });
  expect(h.result.current.mutes.pending).toBe(false);
  expect(h.result.current.mutes.error).toContain('No pudimos confirmar');
  expect(h.result.current.mutes.alertState?.serverMuted).toBe(false);
});

it('finishes saving after a confirmed snapshot even while the live feed is recovering', async () => {
  const h = harness();
  await settle(() => h.result.current.owner.retainScopes([serverId]));
  await settle(() => h.live.ready());
  await settle(() => h.live.heartbeat('1', '0', false));
  expect(h.result.current.owner.scopeHealth[serverId]).toBe('recovering');
  await settle(() => {
    void h.result.current.mutes.setMuted(undefined, true);
  });
  expect(h.result.current.mutes.alertState?.serverMuted).toBe(true);
  expect(h.result.current.mutes.pending).toBe(false);
  expect(h.result.current.mutes.error).toBe('');
});
