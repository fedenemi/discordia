import { act, createElement } from 'react';
import { createRoot, type Root } from 'test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UnreadError, type UnreadAdapter } from '@discordia/shared';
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
    vi.clearAllMocks();
  });

  it('marks only a visible message within the gap-free boundary', async () => {
    const markChannel = vi
      .fn<NonNullable<UnreadAdapter['markChannel']>>()
      .mockResolvedValue(3);
    let read!: ReadState;
    function Harness() {
      read = useViewedReadProgress({
        serverId: 'server',
        channelId: 'channel',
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
      'server',
      'channel',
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
        serverId: 'server',
        channelId: 'channel',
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
