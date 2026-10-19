import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useServerList } from './hooks';
import { mockServersAdapter } from './mockServersAdapter';
import { deferred } from '../notifications/unreadLive.test-support';
import type { ServerPage } from './servers';

const ownerMembershipId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

afterEach(cleanup);
it('removes immediately, fences a stale page, and restarts from an authoritative first page', async () => {
  const oldPage = deferred<ServerPage>();
  const refresh = deferred<ServerPage>();
  const list = vi
    .fn()
    .mockResolvedValueOnce({
      servers: [
        { id: 'left', name: 'Old', ownerMembershipId },
        { id: 'stay', name: 'Other', ownerMembershipId },
      ],
      nextCursor: 'obsolete-cursor',
    })
    .mockReturnValueOnce(oldPage.promise)
    .mockReturnValueOnce(refresh.promise);
  const adapter = { ...mockServersAdapter, list };
  const h = renderHook(() => useServerList(adapter));
  await waitFor(() => expect(h.result.current.data).toHaveLength(2));
  let paging!: Promise<void>;
  act(() => {
    paging = h.result.current.loadMore();
  });
  act(() => h.result.current.remove('left'));
  expect(h.result.current.data.map((x) => x.id)).toEqual(['stay']);
  await act(async () => {
    oldPage.resolve({
      servers: [{ id: 'left', name: 'Stale', ownerMembershipId }],
      nextCursor: null,
    });
    await paging;
  });
  expect(h.result.current.data.map((x) => x.id)).toEqual(['stay']);
  await act(async () => {
    refresh.resolve({
      servers: [{ id: 'stay', name: 'Other', ownerMembershipId }],
      nextCursor: null,
    });
  });
  expect(list).toHaveBeenNthCalledWith(3);
  expect(h.result.current.nextCursor).toBeNull();
});
