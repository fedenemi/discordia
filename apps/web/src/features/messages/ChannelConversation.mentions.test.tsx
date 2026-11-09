import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  type ChannelMessagesWithHistoryAdapter,
  type MentionOptionsReader,
  type ProfileNamesReader,
  type SendChannelMessage,
} from '@discordia/shared';
import {
  mentionUserId,
  mentionUser,
  mentionMessageFixture,
  mentionNames,
} from '../../../../../packages/shared/src/messages/mentions.testFixtures';
import { session } from '../../../../../packages/shared/src/messages/messageSearch.testFixtures';
import { ChannelConversation } from './ChannelConversation';

const serverId = mentionMessageFixture.serverId;
const channelId = mentionMessageFixture.channelId;

beforeEach(() => {
  setActiveSession(session);
});

afterEach(() => {
  cleanup();
  clearActiveSession();
});

function mockAdapter(
  sendFn = vi.fn<
    (cmd: SendChannelMessage) => Promise<typeof mentionMessageFixture>
  >(),
): ChannelMessagesWithHistoryAdapter {
  return {
    loadHistory: vi.fn(async () => ({ messages: [mentionMessageFixture] })),
    connect: vi.fn(async (_context, listener) => {
      listener.onStatus('connected');
      return {
        send: sendFn,
        close: vi.fn(),
      };
    }),
  };
}

describe('ChannelConversation mentions (Web)', () => {
  it('renders approved mentions highlighted and keeps unapproved tokens plain text', async () => {
    const adapter = mockAdapter();
    const profileNamesReader: ProfileNamesReader = vi.fn(
      async () => mentionNames,
    );

    render(
      <ChannelConversation
        serverName="Discordia Test"
        serverId={serverId}
        channelName="general"
        channelId={channelId}
        adapter={adapter}
        profileNamesReader={profileNamesReader}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Conectado')).toBeInTheDocument();
    });

    // Approved mention rendered with pill class
    const pill = await screen.findByText('@Lucía 🚀');
    expect(pill.className).toContain('mention-pill');

    // Unapproved token rendered as plain text
    expect(screen.getByText(/@everyone/)).toBeInTheDocument();
    expect(screen.getByText(/@everyone/).className).not.toContain(
      'mention-pill',
    );
  });

  it('opens selector on @, filters, navigates with arrows, selects with Enter, and closes with Escape', async () => {
    const sent: SendChannelMessage[] = [];
    const adapter = mockAdapter(
      vi.fn(async (cmd) => {
        sent.push(cmd);
        return {
          ...mentionMessageFixture,
          content: cmd.content,
          clientMessageId: cmd.clientMessageId,
        };
      }),
    );
    const mentionReader: MentionOptionsReader = vi.fn(async () => ({
      options: [mentionUser],
      nextCursor: null,
      canMentionEveryone: true,
    }));
    const profileNamesReader: ProfileNamesReader = vi.fn(
      async () => mentionNames,
    );

    render(
      <ChannelConversation
        serverName="Discordia Test"
        serverId={serverId}
        channelName="general"
        channelId={channelId}
        adapter={adapter}
        mentionOptionsReader={mentionReader}
        profileNamesReader={profileNamesReader}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Conectado')).toBeInTheDocument();
    });

    const input = screen.getByRole('textbox', {
      name: 'Mensaje para #general',
    });

    // Typing @ opens the selector
    act(() => {
      fireEvent.change(input, { target: { value: '@', selectionStart: 1 } });
    });

    const listbox = await screen.findByRole('listbox', {
      name: 'Opciones de mención',
    });
    expect(listbox).toBeInTheDocument();
    expect(input).toHaveAttribute('role', 'combobox');
    expect(input).toHaveAttribute('aria-expanded', 'true');

    // Option for Lucía 🚀 is displayed
    const option = await screen.findByRole('option', { name: /Lucía/i });
    expect(option).toBeInTheDocument();

    // Arrow down & up navigation
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });

    // Enter selects the active option
    act(() => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });

    // Mention inserted in draft with visible text
    expect(input).toHaveValue('@Lucía 🚀');

    // Send the message
    const sendButton = screen.getByRole('button', { name: 'Enviar mensaje' });
    await act(async () => {
      fireEvent.click(sendButton);
    });

    expect(sent).toHaveLength(1);
    expect(sent[0].content).toBe(`<@${mentionUserId}>`);

    // Selector closes with Escape
    act(() => {
      fireEvent.change(input, { target: { value: '@', selectionStart: 1 } });
    });
    expect(await screen.findByRole('listbox')).toBeInTheDocument();

    act(() => {
      fireEvent.keyDown(input, { key: 'Escape' });
    });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('clarifies partial search when hasMore is true and allows loadMore', async () => {
    const adapter = mockAdapter();
    const mentionReader: MentionOptionsReader = vi.fn(async ({ cursor }) => ({
      options: [mentionUser],
      nextCursor: cursor ? null : 'cursor-page-2',
      canMentionEveryone: false,
    }));

    render(
      <ChannelConversation
        serverName="Discordia Test"
        serverId={serverId}
        channelName="general"
        channelId={channelId}
        adapter={adapter}
        mentionOptionsReader={mentionReader}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Conectado')).toBeInTheDocument();
    });

    const input = screen.getByRole('textbox');
    act(() => {
      fireEvent.change(input, { target: { value: '@', selectionStart: 1 } });
    });

    // Partial search clarification
    expect(
      await screen.findByText('La búsqueda solo abarca las páginas cargadas.'),
    ).toBeInTheDocument();

    const loadMoreButton = screen.getByRole('button', {
      name: 'Cargar más resultados',
    });
    act(() => {
      fireEvent.click(loadMoreButton);
    });

    expect(mentionReader).toHaveBeenCalledTimes(2);
  });

  it('selector failure does not block sending regular messages', async () => {
    const sent: SendChannelMessage[] = [];
    const adapter = mockAdapter(
      vi.fn(async (cmd) => {
        sent.push(cmd);
        return {
          ...mentionMessageFixture,
          content: cmd.content,
        };
      }),
    );
    const mentionReader: MentionOptionsReader = vi.fn(async () => {
      throw new Error('Servicio de menciones no disponible');
    });

    render(
      <ChannelConversation
        serverName="Discordia Test"
        serverId={serverId}
        channelName="general"
        channelId={channelId}
        adapter={adapter}
        mentionOptionsReader={mentionReader}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Conectado')).toBeInTheDocument();
    });

    const input = screen.getByRole('textbox');
    act(() => {
      fireEvent.change(input, {
        target: { value: '@algo', selectionStart: 5 },
      });
    });

    // Shows error alert with retry button
    expect(
      await screen.findByText(/No pudimos cargar las opciones de menciones/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Reintentar' }),
    ).toBeInTheDocument();

    // User can still type and send regular message without being blocked
    act(() => {
      fireEvent.change(input, {
        target: { value: 'Mensaje normal', selectionStart: 14 },
      });
    });

    const sendButton = screen.getByRole('button', { name: 'Enviar mensaje' });
    expect(sendButton).not.toBeDisabled();

    await act(async () => {
      fireEvent.click(sendButton);
    });

    expect(sent).toHaveLength(1);
    expect(sent[0].content).toBe('Mensaje normal');
  });
});
