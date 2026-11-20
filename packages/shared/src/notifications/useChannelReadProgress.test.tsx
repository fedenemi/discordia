// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import type { UnreadAdapter } from './unread';
import { useChannelReadProgress } from './useChannelReadProgress';

function signIn(sessionId = 'session-1') {
  setActiveSession({
    accessToken: 'a.b.c',
    tokenType: 'Bearer',
    accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
    sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    identity: { userId: 'user-1', sessionId, isStaff: false },
  });
}

function adapterWith(markChannel: UnreadAdapter['markChannel']): UnreadAdapter {
  return {
    readServer: async (serverId) => ({
      serverId,
      hasUnread: false,
      unreadChannelIds: [],
    }),
    markChannel,
  };
}

type Props = { sequence?: number; active: boolean; channel?: string };

function mount(adapter: UnreadAdapter, initial: Props) {
  return renderHook(
    ({ sequence, active, channel = 'c1' }: Props) =>
      useChannelReadProgress('s1', channel, sequence, active, adapter),
    { initialProps: initial },
  );
}

const settle = () => act(async () => {});

afterEach(() => clearActiveSession());

describe('useChannelReadProgress', () => {
  it('marks the visible sequence once and only moves forward', async () => {
    signIn();
    const mark = vi.fn(async (_s, _c, sequence: number) => sequence);
    const hook = mount(adapterWith(mark), { sequence: 5, active: true });
    await settle();
    expect(mark).toHaveBeenCalledTimes(1);
    expect(mark).toHaveBeenLastCalledWith('s1', 'c1', 5, expect.anything());

    hook.rerender({ sequence: 5, active: true });
    hook.rerender({ sequence: 3, active: true });
    await settle();
    expect(mark).toHaveBeenCalledTimes(1);

    hook.rerender({ sequence: 8, active: true });
    await settle();
    expect(mark).toHaveBeenLastCalledWith('s1', 'c1', 8, expect.anything());
  });

  it('waits until the conversation is actually visible', async () => {
    signIn();
    const mark = vi.fn(async (_s, _c, sequence: number) => sequence);
    const hook = mount(adapterWith(mark), { sequence: 4, active: false });
    await settle();
    expect(mark).not.toHaveBeenCalled();

    hook.rerender({ sequence: undefined, active: true });
    await settle();
    expect(mark).not.toHaveBeenCalled();

    hook.rerender({ sequence: 4, active: true });
    await settle();
    expect(mark).toHaveBeenCalledTimes(1);
  });

  it('retries a failed write on the next change', async () => {
    signIn();
    const mark = vi
      .fn<NonNullable<UnreadAdapter['markChannel']>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementation(async (_s, _c, sequence) => sequence);
    const hook = mount(adapterWith(mark), { sequence: 2, active: true });
    await settle();
    expect(mark).toHaveBeenCalledTimes(1);

    hook.rerender({ sequence: 2, active: false });
    hook.rerender({ sequence: 2, active: true });
    await settle();
    expect(mark).toHaveBeenCalledTimes(2);
  });

  it('starts over for another channel and does nothing without the capability', async () => {
    signIn();
    const mark = vi.fn(async (_s, _c, sequence: number) => sequence);
    const hook = mount(adapterWith(mark), { sequence: 9, active: true });
    await settle();
    hook.rerender({ sequence: 1, active: true, channel: 'c2' });
    await settle();
    expect(mark).toHaveBeenLastCalledWith('s1', 'c2', 1, expect.anything());

    const none = adapterWith(undefined);
    mount(none, { sequence: 9, active: true });
    await settle();
    expect(mark).toHaveBeenCalledTimes(2);
  });
});
