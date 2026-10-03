import { act, createElement } from 'react';
import { createRoot, type Root } from 'test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  UnreadError,
  NotificationSessionProvider,
  setActiveSession,
  clearActiveSession,
  useServerUnreadSnapshots,
  type UnreadAdapter,
} from '@discordia/shared';
import {
  deferred,
  liveHarness,
  session,
} from '../../../../../packages/shared/src/notifications/unreadLive.test-support';
import { useViewedReadProgress } from './useViewedReadProgress';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: () => ({ remove: () => undefined }),
  },
}));

type ReadState = ReturnType<typeof useViewedReadProgress>;

function layout(y: number, height: number) {
  return { nativeEvent: { layout: { x: 0, y, width: 100, height } } } as Parameters<
    ReadState['onMessageLayout']
  >[1];
}

describe('Mobile viewed read progress', () => {
  let root: Root;
  afterEach(async () => {
    if (root) await act(async () => root.unmount());
    clearActiveSession();
    vi.clearAllMocks();
  });

  it.each([true, false])(
    'invalidates the shared owner after a visible native write succeeds=%s (T5 / AC3)',
    async succeeds => {
      setActiveSession(session);
      const live = liveHarness();
      const write = deferred<number>();
      const readServer = vi
        .fn<UnreadAdapter['readServer']>()
        .mockResolvedValueOnce({
          serverId: '10000000-0000-4000-8000-000000000001',
          hasUnread: true,
          unreadChannelIds: ['11000000-0000-4000-8000-000000000001'],
        })
        .mockResolvedValue({
          serverId: '10000000-0000-4000-8000-000000000001',
          hasUnread: false,
          unreadChannelIds: [],
        });
      const adapter: UnreadAdapter = {
        readServer,
        markChannel: vi.fn().mockReturnValue(write.promise),
      };
      let unread!: ReturnType<typeof useServerUnreadSnapshots>;
      let read!: ReadState;
      function Harness() {
        unread = useServerUnreadSnapshots(
          ['10000000-0000-4000-8000-000000000001'],
          adapter,
        );
        read = useViewedReadProgress({
          serverId: '10000000-0000-4000-8000-000000000001',
          channelId: '11000000-0000-4000-8000-000000000001',
          contiguousSequence: 2,
          adapter,
        });
        return createElement('View');
      }
      root = createRoot();
      await act(async () =>
        root.render(
          <NotificationSessionProvider adapter={adapter} liveAdapter={live.adapter}>
            <Harness />
          </NotificationSessionProvider>,
        ),
      );
      await act(async () => {
        live.ready();
        live.heartbeat();
      });
      expect(unread.snapshots['10000000-0000-4000-8000-000000000001'].hasUnread).toBe(
        true,
      );
      await act(async () => {
        read.onViewportLayout(layout(0, 100));
        read.onMessageLayout(2, layout(10, 40));
      });
      expect(adapter.markChannel).toHaveBeenCalledWith(
        '10000000-0000-4000-8000-000000000001',
        '11000000-0000-4000-8000-000000000001',
        2,
        expect.any(AbortSignal),
      );
      expect(readServer).toHaveBeenCalledTimes(1);
      await act(async () => {
        if (succeeds) write.resolve(2);
        else write.reject(new UnreadError('read_conflict'));
      });
      if (succeeds) {
        expect(readServer).toHaveBeenCalledTimes(2);
        expect(unread.snapshots['10000000-0000-4000-8000-000000000001'].hasUnread).toBe(
          false,
        );
      } else {
        expect(readServer).toHaveBeenCalledTimes(1);
        expect(unread.snapshots['10000000-0000-4000-8000-000000000001'].hasUnread).toBe(
          true,
        );
        expect(read.error).toContain('Intentá nuevamente');
      }
    },
  );

  it('cancels an in-flight native viewed write when the owner leaves (T5 / AC5)', async () => {
    setActiveSession(session);
    const live = liveHarness();
    const write = deferred<number>();
    const adapter: UnreadAdapter = {
      readServer: vi.fn(),
      markChannel: vi.fn().mockReturnValue(write.promise),
    };
    let read!: ReadState;
    function Harness() {
      read = useViewedReadProgress({
        serverId: '10000000-0000-4000-8000-000000000001',
        channelId: '11000000-0000-4000-8000-000000000001',
        contiguousSequence: 1,
        adapter,
      });
      return createElement('View');
    }
    root = createRoot();
    await act(async () =>
      root.render(
        <NotificationSessionProvider adapter={adapter} liveAdapter={live.adapter}>
          <Harness />
        </NotificationSessionProvider>,
      ),
    );
    await act(async () => {
      read.onViewportLayout(layout(0, 100));
      read.onMessageLayout(1, layout(10, 40));
    });
    const signal = vi.mocked(adapter.markChannel!).mock.calls[0][3];
    await act(async () => root.unmount());
    expect(signal.aborted).toBe(true);
    await act(async () => write.resolve(1));
    expect(adapter.readServer).not.toHaveBeenCalled();
  });

  it('marks only a visible message within the gap-free boundary', async () => {
    const markChannel = vi
      .fn<NonNullable<UnreadAdapter['markChannel']>>()
      .mockResolvedValue(3);
    let read!: ReadState;
    function Harness() {
      read = useViewedReadProgress({
        serverId: '10000000-0000-4000-8000-000000000001',
        channelId: '11000000-0000-4000-8000-000000000001',
        contiguousSequence: 3,
        adapter: { readServer: vi.fn(), markChannel },
      });
      return createElement('View');
    }
    root = createRoot();
    await act(async () => root.render(createElement(Harness)));
    expect(markChannel).not.toHaveBeenCalled();
    await act(async () => {
      read.onViewportLayout(layout(0, 100));
      read.onListLayout(layout(0, 200));
      read.onMessageLayout(3, layout(120, 40));
      read.onMessageLayout(5, layout(65, 40));
      await Promise.resolve();
    });
    expect(markChannel).not.toHaveBeenCalled();
    await act(async () => {
      read.onScroll(100);
      await Promise.resolve();
    });
    expect(markChannel).toHaveBeenCalledTimes(1);
    expect(markChannel).toHaveBeenCalledWith(
      '10000000-0000-4000-8000-000000000001',
      '11000000-0000-4000-8000-000000000001',
      3,
      expect.any(AbortSignal),
    );
  });

  it('shows a failed write until a person retries', async () => {
    const markChannel = vi
      .fn<NonNullable<UnreadAdapter['markChannel']>>()
      .mockRejectedValueOnce(new UnreadError('read_conflict'))
      .mockResolvedValue(2);
    let read!: ReadState;
    function Harness() {
      read = useViewedReadProgress({
        serverId: '10000000-0000-4000-8000-000000000001',
        channelId: '11000000-0000-4000-8000-000000000001',
        contiguousSequence: 2,
        adapter: { readServer: vi.fn(), markChannel },
      });
      return createElement('View');
    }
    root = createRoot();
    await act(async () => root.render(createElement(Harness)));
    await act(async () => {
      read.onViewportLayout(layout(0, 100));
      read.onMessageLayout(2, layout(10, 40));
      await Promise.resolve();
    });
    expect(markChannel).toHaveBeenCalledTimes(1);
    expect(read.error).toContain('Intentá nuevamente');
    await act(async () => {
      read.retry();
      await Promise.resolve();
    });
    expect(markChannel).toHaveBeenCalledTimes(2);
    expect(read.error).toBe('');
  });
});
