import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setAuthenticatedUser,
} from '../auth/activeSession';
import { useVoicePresence } from './useVoicePresence';
import type { VoicePresenceWatch } from './voicePresence';

beforeEach(() =>
  setAuthenticatedUser({ email: 'ana@example.test', displayName: 'Ana' }),
);
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.useRealTimers();
});
function harness() {
  const calls: VoicePresenceWatch[] = [];
  return {
    calls,
    adapter: {
      watch: vi.fn((input: VoicePresenceWatch) => {
        calls.push(input);
      }),
    },
  };
}
const participant = {
  participant_id: 'participant',
  user_id: 'user',
  displayName: 'Bruno',
};

describe('shared voice-presence lifecycle', () => {
  it('replaces rosters, clears access loss, and rejects late callbacks after a server change', () => {
    const live = harness();
    const view = renderHook(
      ({ server }) => useVoicePresence(server, ['voice'], live.adapter),
      { initialProps: { server: 'one' } },
    );
    act(() =>
      live.calls[0].onChannel('voice', {
        status: 'ready',
        participants: [participant],
      }),
    );
    expect(view.result.current.channels.voice.participants).toEqual([
      participant,
    ]);
    act(() =>
      live.calls[0].onChannel('voice', {
        status: 'unavailable',
        participants: [],
      }),
    );
    expect(view.result.current.channels.voice.participants).toEqual([]);
    view.rerender({ server: 'two' });
    expect(live.calls[0].signal.aborted).toBe(true);
    act(() =>
      live.calls[0].onChannel('voice', {
        status: 'ready',
        participants: [participant],
      }),
    );
    expect(view.result.current.channels.voice.status).toBe('loading');
  });

  it('reconnects with fresh watches and fences the old connection even after reconnection', async () => {
    vi.useFakeTimers();
    const live = harness();
    const view = renderHook(() =>
      useVoicePresence('server', ['voice'], live.adapter),
    );
    act(() =>
      live.calls[0].onChannel('voice', {
        status: 'ready',
        participants: [participant],
      }),
    );
    act(() => live.calls[0].onDisconnected());
    expect(view.result.current.channels.voice).toEqual({
      status: 'error',
      participants: [],
    });
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(live.calls).toHaveLength(2);
    act(() =>
      live.calls[0].onChannel('voice', {
        status: 'ready',
        participants: [participant],
      }),
    );
    expect(view.result.current.channels.voice.status).toBe('loading');
    view.unmount();
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(live.calls).toHaveLength(2);
  });

  it('uses navigable 50-channel pages and clears watches when backgrounded or logged out', () => {
    const live = harness();
    const ids = Array.from({ length: 51 }, (_, index) => `voice-${index}`);
    const view = renderHook(
      ({ enabled }) =>
        useVoicePresence('server', ids, live.adapter, undefined, enabled),
      { initialProps: { enabled: true } },
    );
    expect(live.calls[0].channelIds).toHaveLength(50);
    expect(view.result.current.pageCount).toBe(2);
    act(() => view.result.current.setPage(1));
    expect(live.calls[0].signal.aborted).toBe(true);
    expect(live.calls[1].channelIds).toEqual(['voice-50']);
    view.rerender({ enabled: false });
    expect(live.calls[1].signal.aborted).toBe(true);
    expect(view.result.current.channels).toEqual({});
    view.rerender({ enabled: true });
    act(() => clearActiveSession());
    expect(live.calls[2].signal.aborted).toBe(true);
    expect(view.result.current.channels).toEqual({});
    expect(live.calls).toHaveLength(3);
  });

  it('retry replaces the current watch and removing a channel discards its old data', () => {
    const live = harness();
    const view = renderHook(
      ({ ids }) => useVoicePresence('server', ids, live.adapter),
      { initialProps: { ids: ['one', 'two'] } },
    );
    act(() =>
      live.calls[0].onChannel('one', {
        status: 'ready',
        participants: [participant],
      }),
    );
    act(() => view.result.current.retry());
    expect(live.calls[0].signal.aborted).toBe(true);
    view.rerender({ ids: ['two'] });
    expect(view.result.current.channels.one).toBeUndefined();
    expect(live.calls[2].channelIds).toEqual(['two']);
  });
});
