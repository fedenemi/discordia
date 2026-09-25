import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChannelMessage, UnreadAdapter } from '@discordia/shared';
import { useViewedReadProgress } from './useViewedReadProgress';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const message = (sequence: number): ChannelMessage => ({
  id: `message-${sequence}`,
  serverId: 'server-1',
  channelId: 'channel-1',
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
    serverId: 'server-1',
    channelId: 'channel-1',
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
        'server-1',
        'channel-1',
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
