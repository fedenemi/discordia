import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { type ChannelMessagesWithHistoryAdapter } from '@discordia/shared';
import { ChannelConversation } from './ChannelConversation';

afterEach(cleanup);

it('shows the current topic without reconnecting messages and omits empty topics', async () => {
  const adapter: ChannelMessagesWithHistoryAdapter = {
    loadHistory: async () => ({ messages: [] }),
    connect: vi.fn(async () => ({ send: vi.fn(), close: vi.fn() })),
  };
  const show = (topic?: string) => (
    <ChannelConversation
      serverId="server"
      channelId="channel"
      serverName="Servidor"
      channelName="general"
      channelTopic={topic}
      adapter={adapter}
    />
  );
  const view = render(show('Tema guardado'));
  expect(screen.getByText('Tema guardado')).toBeInTheDocument();
  await waitFor(() => expect(adapter.connect).toHaveBeenCalledOnce());
  const longTopic = 'Descripción extensa '.repeat(25);
  view.rerender(show(longTopic));
  expect(view.container.querySelector('.channel-topic')).toHaveTextContent(
    longTopic.trim(),
  );
  expect(screen.queryByText('Tema guardado')).not.toBeInTheDocument();
  expect(adapter.connect).toHaveBeenCalledOnce();
  view.rerender(show(''));
  expect(view.container.querySelector('.channel-topic')).toBeNull();
  view.rerender(show());
  expect(view.container.querySelector('.channel-topic')).toBeNull();
  view.unmount();
  const fresh = render(show('Tema guardado después de recargar'));
  expect(
    screen.getByText('Tema guardado después de recargar'),
  ).toBeInTheDocument();
  fresh.unmount();
});
