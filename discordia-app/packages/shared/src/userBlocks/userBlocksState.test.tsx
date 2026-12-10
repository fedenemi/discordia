import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode, useEffect, useState, type PropsWithChildren } from 'react';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { UserBlockError, type UserBlocksAdapter } from './userBlocks';
import {
  UserBlocksProvider,
  useUserBlock,
  useUserBlockList,
  type UserBlockChangeResult,
} from './userBlocksState';

const id = (index: number) =>
  `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const session = {
  accessToken: 'access-token',
  tokenType: 'Bearer' as const,
  accessTokenExpiresAt: '2099-01-01T00:00:00Z',
  sessionExpiresAt: '2099-01-08T00:00:00Z',
  identity: { userId: id(1), sessionId: id(2), isStaff: false },
};

function adapter(
  overrides: Partial<UserBlocksAdapter> = {},
): UserBlocksAdapter {
  return {
    list: vi.fn(async () => ({ blocks: [], nextCursor: null })),
    state: vi.fn(async () => false),
    block: vi.fn(async () => undefined),
    unblock: vi.fn(async () => undefined),
    ...overrides,
  };
}

function wrapper(value: UserBlocksAdapter) {
  return function Wrapper({ children }: PropsWithChildren) {
    return <UserBlocksProvider adapter={value}>{children}</UserBlocksProvider>;
  };
}

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

describe('shared user block state', () => {
  it.each([false, true])(
    'does not repeat a profile-open read after it settles (error: %s)',
    async (fails) => {
      const state = vi
        .fn<UserBlocksAdapter['state']>()
        .mockImplementationOnce(async () => {
          if (fails) throw new UserBlockError('service_unavailable');
          return false;
        })
        .mockResolvedValueOnce(true)
        .mockReturnValue(new Promise<boolean>(() => undefined));
      const view = renderHook(
        ({ target }) => {
          const action = useUserBlock(target);
          const { inspect } = action;
          useEffect(() => {
            void inspect();
          }, [inspect]);
          return action;
        },
        {
          wrapper: wrapper(adapter({ state })),
          initialProps: { target: id(3) },
        },
      );

      await waitFor(() =>
        expect(view.result.current.phase).toBe(fails ? 'error' : 'ready'),
      );
      expect(state).toHaveBeenCalledTimes(1);
      await act(async () => view.result.current.inspect());
      expect(state).toHaveBeenCalledTimes(2);
      expect(view.result.current.blocked).toBe(true);
      view.rerender({ target: id(4) });
      expect(state).toHaveBeenCalledTimes(3);
      expect(state.mock.calls[2][0]).toBe(id(4));
    },
  );

  it('reads before mutation, serializes duplicate confirmation, and rereads after 204', async () => {
    let finish!: () => void;
    const value = adapter({
      list: vi.fn(async () => ({
        blocks: [{ userId: id(3), blockedAt: '2026-10-20T01:00:00Z' }],
        nextCursor: null,
      })),
      state: vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true),
      block: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      ),
    });
    const view = renderHook(() => useUserBlock(id(3)), {
      wrapper: wrapper(value),
    });
    await act(async () => view.result.current.inspect());
    expect(view.result.current.blocked).toBe(false);
    let first!: Promise<UserBlockChangeResult>;
    let duplicate!: Promise<UserBlockChangeResult>;
    act(() => {
      first = view.result.current.block();
      duplicate = view.result.current.block();
    });
    expect(value.block).toHaveBeenCalledOnce();
    await act(async () => {
      finish();
      await first;
      await duplicate;
    });
    expect(value.state).toHaveBeenCalledTimes(2);
    expect(view.result.current).toMatchObject({
      phase: 'ready',
      blocked: true,
      error: '',
    });
  });

  it('does not claim success after an uncertain write until an explicit read confirms it', async () => {
    const value = adapter({
      state: vi
        .fn()
        .mockResolvedValueOnce(false)
        .mockRejectedValueOnce(new Error('provider detail'))
        .mockResolvedValueOnce(true),
      block: vi.fn().mockRejectedValue(new UserBlockError('uncertain')),
    });
    const view = renderHook(() => useUserBlock(id(3)), {
      wrapper: wrapper(value),
    });
    await act(async () => view.result.current.inspect());
    await act(async () => view.result.current.block());
    expect(view.result.current.phase).toBe('uncertain');
    expect(view.result.current.blocked).toBeNull();
    expect(view.result.current.error).not.toContain('provider detail');
    await act(async () => view.result.current.inspect());
    expect(view.result.current).toMatchObject({
      phase: 'ready',
      blocked: true,
    });
    expect(value.block).toHaveBeenCalledOnce();
  });

  it('loads bounded pages without treating a partial page as the complete list', async () => {
    const value = adapter({
      list: vi
        .fn()
        .mockResolvedValueOnce({
          blocks: [{ userId: id(3), blockedAt: '2026-10-20T01:00:00Z' }],
          nextCursor: id(3),
        })
        .mockResolvedValueOnce({
          blocks: [{ userId: id(4), blockedAt: '2026-10-19T01:00:00Z' }],
          nextCursor: null,
        }),
    });
    const view = renderHook(() => useUserBlockList(), {
      wrapper: wrapper(value),
    });
    await waitFor(() => expect(view.result.current.blocks).toHaveLength(1));
    expect(view.result.current.nextCursor).toBe(id(3));
    await act(async () => view.result.current.loadMore());
    expect(view.result.current.blocks.map(({ userId }) => userId)).toEqual([
      id(3),
      id(4),
    ]);
    expect(value.list).toHaveBeenNthCalledWith(
      2,
      id(3),
      expect.any(AbortSignal),
    );
  });

  it('reconciles cached targets only after a complete refreshed list proves absence', async () => {
    const value = adapter({
      list: vi
        .fn()
        .mockResolvedValueOnce({
          blocks: [{ userId: id(3), blockedAt: '2026-10-20T01:00:00Z' }],
          nextCursor: null,
        })
        .mockResolvedValueOnce({ blocks: [], nextCursor: null }),
    });
    const view = renderHook(
      () => ({ list: useUserBlockList(), target: useUserBlock(id(3)) }),
      { wrapper: wrapper(value) },
    );
    await waitFor(() => expect(view.result.current.target.blocked).toBe(true));
    await act(async () => view.result.current.list.refresh());
    expect(view.result.current.target).toMatchObject({
      phase: 'ready',
      blocked: false,
    });
  });

  it('retires a late read immediately when the logical session changes', async () => {
    let finish!: (blocked: boolean) => void;
    const value = adapter({
      state: vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            finish = resolve;
          }),
      ),
    });
    const view = renderHook(() => useUserBlock(id(3)), {
      wrapper: wrapper(value),
    });
    act(() => void view.result.current.inspect());
    expect(view.result.current.phase).toBe('loading');
    act(() =>
      setActiveSession({
        ...session,
        identity: { ...session.identity, sessionId: id(99) },
      }),
    );
    expect(view.result.current.phase).toBe('idle');
    await act(async () => finish(true));
    expect(view.result.current).toMatchObject({ phase: 'idle', blocked: null });
  });

  it('preserves descendant state while clearing cached blocks on logout and account replacement', async () => {
    const value = adapter({ state: vi.fn(async () => true) });
    const view = renderHook(
      () => {
        const [draft, setDraft] = useState('');
        return { draft, setDraft, target: useUserBlock(id(3)) };
      },
      { wrapper: wrapper(value) },
    );
    act(() => view.result.current.setDraft('unfinished registration'));
    await act(async () => view.result.current.target.inspect());
    expect(view.result.current.target.blocked).toBe(true);
    act(() => setActiveSession({ ...session, accessToken: 'renewed-access' }));
    expect(view.result.current.target.blocked).toBe(true);
    const retiredInspect = view.result.current.target.inspect;
    act(() => clearActiveSession());
    expect(view.result.current.draft).toBe('unfinished registration');
    expect(view.result.current.target).toMatchObject({
      phase: 'idle',
      blocked: null,
    });
    await act(async () => retiredInspect());
    expect(value.state).toHaveBeenCalledOnce();
    act(() =>
      setActiveSession({
        ...session,
        identity: { ...session.identity, userId: id(99) },
      }),
    );
    expect(view.result.current.draft).toBe('unfinished registration');
    expect(view.result.current.target).toMatchObject({
      phase: 'idle',
      blocked: null,
    });
    await act(async () => view.result.current.target.inspect());
    expect(view.result.current.target.blocked).toBe(true);
  });

  it('aborts an old mutation without reconciling it into the replacement session', async () => {
    let finish!: () => void;
    const value = adapter({
      block: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      ),
    });
    const view = renderHook(() => useUserBlock(id(3)), {
      wrapper: wrapper(value),
    });
    let mutation!: Promise<UserBlockChangeResult>;
    act(() => {
      mutation = view.result.current.block();
    });
    const signal = vi.mocked(value.block).mock.calls[0][1];
    act(() =>
      setActiveSession({
        ...session,
        identity: { ...session.identity, sessionId: id(99) },
      }),
    );
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      finish();
      await mutation;
    });
    expect(view.result.current).toMatchObject({ phase: 'idle', blocked: null });
    expect(value.state).not.toHaveBeenCalled();
    expect(value.list).not.toHaveBeenCalled();
  });

  it('rereads the list for a new account and ignores a late page from the previous account', async () => {
    let finish!: (page: {
      blocks: { userId: string; blockedAt: string }[];
      nextCursor: null;
    }) => void;
    const value = adapter({
      list: vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        )
        .mockResolvedValueOnce({ blocks: [], nextCursor: null }),
    });
    const view = renderHook(() => useUserBlockList(), {
      wrapper: wrapper(value),
    });
    const signal = vi.mocked(value.list).mock.calls[0][1];
    act(() =>
      setActiveSession({
        ...session,
        identity: { ...session.identity, userId: id(99) },
      }),
    );
    expect(signal?.aborted).toBe(true);
    await waitFor(() => expect(view.result.current.loaded).toBe(true));
    await act(async () =>
      finish({
        blocks: [{ userId: id(3), blockedAt: '2026-10-20T01:00:00Z' }],
        nextCursor: null,
      }),
    );
    expect(view.result.current.blocks).toEqual([]);
    expect(value.list).toHaveBeenCalledTimes(2);
  });

  it('can read the list after Strict Mode replays lifecycle cleanup', async () => {
    const value = adapter();
    const view = renderHook(() => useUserBlockList(), {
      wrapper: ({ children }: PropsWithChildren) => (
        <StrictMode>
          <UserBlocksProvider adapter={value}>{children}</UserBlocksProvider>
        </StrictMode>
      ),
    });
    await waitFor(() => expect(view.result.current.loaded).toBe(true));
    expect(view.result.current.loading).toBe(false);
    expect(view.result.current.blocks).toEqual([]);
  });

  it('reads the authoritative list again after provider remount instead of persisting locally', async () => {
    const value = adapter({
      list: vi
        .fn()
        .mockResolvedValueOnce({
          blocks: [{ userId: id(3), blockedAt: '2026-10-20T01:00:00Z' }],
          nextCursor: null,
        })
        .mockResolvedValueOnce({ blocks: [], nextCursor: null }),
    });
    const first = renderHook(() => useUserBlockList(), {
      wrapper: wrapper(value),
    });
    await waitFor(() => expect(first.result.current.blocks).toHaveLength(1));
    first.unmount();
    const reloaded = renderHook(() => useUserBlockList(), {
      wrapper: wrapper(value),
    });
    await waitFor(() => expect(reloaded.result.current.loaded).toBe(true));
    expect(reloaded.result.current.blocks).toEqual([]);
    expect(value.list).toHaveBeenCalledTimes(2);
  });
});
