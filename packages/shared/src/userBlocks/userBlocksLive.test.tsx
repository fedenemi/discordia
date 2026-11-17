import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { LiveGatewayProvider } from '../live/LiveGatewayProvider';
import { fakeLiveGateway } from '../live/liveGateway.test-support';
import type { UserBlocksAdapter } from './userBlocks';
import {
  UserBlocksProvider,
  useUserBlock,
  useUserBlockList,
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

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

it('follows a block made in another session of the same account', async () => {
  const live = fakeLiveGateway();
  const adapter: UserBlocksAdapter = {
    list: vi
      .fn()
      .mockResolvedValueOnce({ blocks: [], nextCursor: null })
      .mockResolvedValue({
        blocks: [{ userId: id(3), blockedAt: '2026-11-16T01:00:00Z' }],
        nextCursor: null,
      }),
    state: vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true),
    block: vi.fn(async () => undefined),
    unblock: vi.fn(async () => undefined),
  };
  const view = renderHook(
    () => ({ target: useUserBlock(id(3)), list: useUserBlockList() }),
    {
      wrapper: ({ children }: PropsWithChildren) => (
        <LiveGatewayProvider gateway={live.gateway}>
          <UserBlocksProvider adapter={adapter}>{children}</UserBlocksProvider>
        </LiveGatewayProvider>
      ),
    },
  );
  await act(() => view.result.current.target.inspect());
  await waitFor(() => expect(view.result.current.list.loaded).toBe(true));
  expect(view.result.current.target.blocked).toBe(false);
  expect(view.result.current.list.blocks).toEqual([]);

  await act(async () => live.emit('user.blocks.changed'));
  await waitFor(() => expect(view.result.current.target.blocked).toBe(true));
  await waitFor(() =>
    expect(view.result.current.list.blocks.map((row) => row.userId)).toEqual([
      id(3),
    ]),
  );
  expect(adapter.block).not.toHaveBeenCalled();
});

it('reads nothing for an event when no block data is on screen', async () => {
  const live = fakeLiveGateway();
  const adapter: UserBlocksAdapter = {
    list: vi.fn(async () => ({ blocks: [], nextCursor: null })),
    state: vi.fn(async () => false),
    block: vi.fn(async () => undefined),
    unblock: vi.fn(async () => undefined),
  };
  renderHook(() => useUserBlock(id(3)), {
    wrapper: ({ children }: PropsWithChildren) => (
      <LiveGatewayProvider gateway={live.gateway}>
        <UserBlocksProvider adapter={adapter}>{children}</UserBlocksProvider>
      </LiveGatewayProvider>
    ),
  });
  await act(async () => live.emit('user.blocks.changed'));
  expect(adapter.list).not.toHaveBeenCalled();
  expect(adapter.state).not.toHaveBeenCalled();
});
