import {
  cleanup,
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NotificationSessionProvider,
  setActiveSession,
  clearActiveSession,
  useServerUnreadSnapshots,
  type ChannelMessage,
  type UnreadAdapter,
} from '@discordia/shared';
import {
  deferred,
  liveHarness,
  session,
} from '../../../../../packages/shared/src/notifications/unreadLive.test-support';
import { useViewedReadProgress } from './useViewedReadProgress';

afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.restoreAllMocks();
});

const message = (sequence: number): ChannelMessage => ({
  id: `message-${sequence}`,
  serverId: '10000000-0000-4000-8000-000000000001',
  channelId: '11000000-0000-4000-8000-000000000001',
  authorId: 'author-1',
  clientMessageId: `client-${sequence}`,
  sequence,
  content: `Message ${sequence}`,
  createdAt: '2026-09-25T00:00:00Z',
  own: false,
});

function Probe({
  messages,
  cursor,
  adapter,
}: {
  messages: readonly ChannelMessage[];
  cursor: number;
  adapter: UnreadAdapter;
}) {
  const viewed = useViewedReadProgress({
    serverId: '10000000-0000-4000-8000-000000000001',
    channelId: '11000000-0000-4000-8000-000000000001',
    messages,
    contiguousSequence: cursor,
    adapter,
  });
  return (
    <>
      {viewed.error && <p role="alert">{viewed.error}</p>}
      {viewed.error && <button onClick={viewed.retry}>Reintentar</button>}
      <div ref={viewed.listRef}>
        {messages.map((item) => (
          <article key={item.id} data-sequence={item.sequence}>
            {item.content}
          </article>
        ))}
      </div>
    </>
  );
}

describe('viewed read boundary', () => {
  it.each([true, false])(
    'invalidates the shared owner only after a viewed write succeeds=%s (T5 / AC3)',
    async (succeeds) => {
      setActiveSession(session);
      vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
        function (this: Element) {
          return this.tagName === 'ARTICLE'
            ? ({ top: 10, bottom: 50, height: 40 } as DOMRect)
            : ({ top: 0, bottom: 200, height: 200 } as DOMRect);
        },
      );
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
      function Harness() {
        unread = useServerUnreadSnapshots(
          ['10000000-0000-4000-8000-000000000001'],
          adapter,
        );
        return <Probe messages={[message(1)]} cursor={1} adapter={adapter} />;
      }
      render(
        <NotificationSessionProvider
          adapter={adapter}
          liveAdapter={live.adapter}
        >
          <Harness />
        </NotificationSessionProvider>,
      );
      await act(async () => {
        live.ready();
        live.heartbeat();
      });
      await waitFor(() =>
        expect(
          unread.snapshots['10000000-0000-4000-8000-000000000001']?.hasUnread,
        ).toBe(true),
      );
      expect(adapter.markChannel).toHaveBeenCalledWith(
        '10000000-0000-4000-8000-000000000001',
        '11000000-0000-4000-8000-000000000001',
        1,
        expect.any(AbortSignal),
      );
      expect(readServer).toHaveBeenCalledTimes(1);
      await act(async () => {
        if (succeeds) write.resolve(1);
        else write.reject(new Error('private failure'));
      });
      if (succeeds) {
        await waitFor(() =>
          expect(
            unread.snapshots['10000000-0000-4000-8000-000000000001']?.hasUnread,
          ).toBe(false),
        );
        expect(readServer).toHaveBeenCalledTimes(2);
      } else {
        await screen.findByRole('alert');
        expect(readServer).toHaveBeenCalledTimes(1);
        expect(
          unread.snapshots['10000000-0000-4000-8000-000000000001']?.hasUnread,
        ).toBe(true);
        expect(screen.queryByText('private failure')).toBeNull();
      }
    },
  );

  it('ignores a viewed-write completion after the session owner unmounts (T5 / AC5)', async () => {
    setActiveSession(session);
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      bottom: 100,
      height: 100,
    } as DOMRect);
    const live = liveHarness();
    const write = deferred<number>();
    const adapter: UnreadAdapter = {
      readServer: vi.fn(),
      markChannel: vi.fn().mockReturnValue(write.promise),
    };
    const view = render(
      <NotificationSessionProvider adapter={adapter} liveAdapter={live.adapter}>
        <Probe messages={[message(1)]} cursor={1} adapter={adapter} />
      </NotificationSessionProvider>,
    );
    await waitFor(() => expect(adapter.markChannel).toHaveBeenCalledTimes(1));
    const signal = vi.mocked(adapter.markChannel!).mock.calls[0][3];
    view.unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => write.resolve(1));
    expect(adapter.readServer).not.toHaveBeenCalled();
  });
  it('does not advance past an out-of-order visible message', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: Element) {
        return this.tagName === 'ARTICLE'
          ? ({ top: 10, bottom: 50, height: 40 } as DOMRect)
          : ({ top: 0, bottom: 200, height: 200 } as DOMRect);
      },
    );
    const markChannel = vi.fn(
      async (_server: string, _channel: string, sequence: number) => sequence,
    );
    const adapter: UnreadAdapter = { readServer: vi.fn(), markChannel };
    const { rerender } = render(
      <Probe messages={[message(1)]} cursor={1} adapter={adapter} />,
    );
    await waitFor(() => expect(markChannel).toHaveBeenCalledTimes(1));
    rerender(
      <Probe
        messages={[message(1), message(3)]}
        cursor={1}
        adapter={adapter}
      />,
    );
    expect(markChannel).toHaveBeenCalledTimes(1);
    rerender(
      <Probe
        messages={[message(1), message(2), message(3)]}
        cursor={3}
        adapter={adapter}
      />,
    );
    await waitFor(() =>
      expect(markChannel).toHaveBeenCalledWith(
        '10000000-0000-4000-8000-000000000001',
        '11000000-0000-4000-8000-000000000001',
        3,
        expect.any(AbortSignal),
      ),
    );
  });

  it('does not mark a hidden tab and offers retry after a failed request', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    let visible = false;
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() =>
      visible ? 'visible' : 'hidden',
    );
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: Element) {
        return this.tagName === 'ARTICLE'
          ? ({ top: 10, bottom: 50, height: 40 } as DOMRect)
          : ({ top: 0, bottom: 200, height: 200 } as DOMRect);
      },
    );
    const markChannel = vi
      .fn()
      .mockRejectedValueOnce(new Error('private failure'))
      .mockResolvedValueOnce(1);
    const adapter: UnreadAdapter = { readServer: vi.fn(), markChannel };
    render(<Probe messages={[message(1)]} cursor={1} adapter={adapter} />);
    expect(markChannel).not.toHaveBeenCalled();
    visible = true;
    fireEvent(document, new Event('visibilitychange'));
    await screen.findByRole('alert');
    expect(screen.queryByText('private failure')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(markChannel).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});
