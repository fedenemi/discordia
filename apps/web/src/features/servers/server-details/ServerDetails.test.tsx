// apps/web/src/features/servers/server-details/ServerDetails.test.tsx

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ChannelMessagesWithHistoryAdapter,
  ServersAdapter,
  UnreadAdapter,
} from '@discordia/shared';
import { ServerDetails } from './ServerDetails';

const serverDetail = {
  id: 'server-1',
  name: 'La Taberna',
  canDeleteChannels: true,
  channels: [
    { id: 'text-1', name: 'general', kind: 'text' as const },
    { id: 'voice-1', name: 'general-voice', kind: 'voice' as const },
  ],
};

function baseAdapter(overrides: Partial<ServersAdapter> = {}): ServersAdapter {
  return {
    list: vi.fn(),
    open: vi.fn().mockResolvedValue(serverDetail),
    create: vi.fn(),
    createChannel: vi.fn(),
    deleteChannel: vi.fn(),
    ...overrides,
  } as ServersAdapter;
}

function connectedMessagesAdapter(
  connect: ChannelMessagesWithHistoryAdapter['connect'] = vi
    .fn()
    .mockImplementation(async (_context, listener) => {
      listener.onStatus('connected');
      return { close: vi.fn(), send: vi.fn() };
    }),
): ChannelMessagesWithHistoryAdapter {
  return { loadHistory: vi.fn().mockResolvedValue({ messages: [] }), connect };
}

function show({
  adapter = baseAdapter(),
  messagesAdapter = connectedMessagesAdapter(),
  unreadAdapter,
  activeChannelId,
}: {
  adapter?: ServersAdapter;
  messagesAdapter?: ChannelMessagesWithHistoryAdapter;
  unreadAdapter?: UnreadAdapter;
  activeChannelId?: string;
} = {}) {
  const back = vi.fn();
  const openChannel = vi.fn();
  const goHome = vi.fn();
  const refreshSession = vi.fn().mockResolvedValue(undefined);
  render(
    <ServerDetails
      id="server-1"
      adapter={adapter}
      messagesAdapter={messagesAdapter}
      unreadAdapter={unreadAdapter}
      activeChannelId={activeChannelId}
      back={back}
      goHome={goHome}
      openChannel={openChannel}
      refreshSession={refreshSession}
    />,
  );
  return { back, openChannel, goHome, refreshSession };
}

afterEach(cleanup);

describe('ServerDetails', () => {
  it('shows a back button while loading and delegates to back', async () => {
    let resolveOpen: (value: typeof serverDetail) => void = () => {};
    const open = vi.fn(
      () =>
        new Promise<typeof serverDetail>((resolve) => {
          resolveOpen = resolve;
        }),
    );
    const { back } = show({ adapter: baseAdapter({ open }) });

    fireEvent.click(screen.getByRole('button', { name: '← Mis servidores' }));
    expect(back).toHaveBeenCalledTimes(1);

    resolveOpen(serverDetail);
    await screen.findByRole('heading', { name: 'La Taberna' });
  });

  it('shows the home tab once loaded, with the server name and icon', async () => {
    show();
    expect(
      await screen.findByRole('heading', { name: 'La Taberna' }),
    ).toBeInTheDocument();
    expect(screen.getByText('TU SERVIDOR')).toBeInTheDocument();
  });

  it('delegates channel selection to openChannel without changing the tab itself', async () => {
    const { openChannel } = show();
    await screen.findByRole('heading', { name: 'La Taberna' });
    fireEvent.click(screen.getByText('general'));
    expect(openChannel).toHaveBeenCalledWith('text-1');
    // El tab es derivado de activeChannelId (prop), no de estado local:
    // sin que el padre re-renderice con el nuevo activeChannelId, seguimos
    // viendo "home".
    expect(screen.getByText('TU SERVIDOR')).toBeInTheDocument();
  });

  it('renders the text channel and connects the messages adapter when activeChannelId matches it', async () => {
    const connect = vi.fn().mockImplementation(async (_context, listener) => {
      listener.onStatus('connected');
      return { close: vi.fn(), send: vi.fn() };
    });
    show({
      activeChannelId: 'text-1',
      messagesAdapter: connectedMessagesAdapter(connect),
    });
    await waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
    expect(connect.mock.calls[0][0]).toMatchObject({ channelId: 'text-1' });
    expect(screen.queryByText('TU SERVIDOR')).toBeNull();
  });

  it('renders the voice channel with its own join flow when activeChannelId matches it', async () => {
    show({ activeChannelId: 'voice-1' });
    expect(
      await screen.findByRole('heading', { name: 'general-voice' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Unirme a voz' }),
    ).toBeInTheDocument();
  });

  it('returns home via the "Inicio" button, delegating to goHome', async () => {
    const { goHome } = show({ activeChannelId: 'voice-1' });
    await screen.findByRole('heading', { name: 'general-voice' });
    fireEvent.click(screen.getByRole('button', { name: 'Inicio' }));
    expect(goHome).toHaveBeenCalledTimes(1);
  });

  it('calls back from the sidebar "Mis servidores" link once loaded', async () => {
    const { back } = show();
    await screen.findByRole('heading', { name: 'La Taberna' });
    fireEvent.click(screen.getByRole('button', { name: '← Mis servidores' }));
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('redirects home automatically when the URL points to a channel that no longer exists', async () => {
    const { goHome } = show({ activeChannelId: 'ghost-channel' });
    await waitFor(() => expect(goHome).toHaveBeenCalledTimes(1));
  });

  it('shows a per-channel unread badge based on the unread adapter, as a flag (not a count)', async () => {
    const unreadAdapter: UnreadAdapter = {
      readServer: vi.fn().mockResolvedValue({
        serverId: 'server-1',
        hasUnread: true,
        unreadChannelIds: ['text-1'],
      }),
    };
    show({ unreadAdapter });
    await screen.findByRole('heading', { name: 'La Taberna' });
    expect(await screen.findByText('Sin leer')).toBeInTheDocument();
  });
});
