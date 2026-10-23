import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  UserBlocksProvider,
  clearActiveSession,
  setActiveSession,
  type ChannelMessage,
  type ChannelMessagesWithHistoryAdapter,
  type UserBlocksAdapter,
} from '@discordia/shared';
import { ChannelConversation } from '../messages/ChannelConversation';
import { BlockedUsersPanel } from './BlockedUsersPanel';

const id = (index: number) =>
  `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const session = {
  accessToken: 'access-token',
  tokenType: 'Bearer' as const,
  accessTokenExpiresAt: '2099-01-01T00:00:00Z',
  sessionExpiresAt: '2099-01-08T00:00:00Z',
  identity: { userId: id(1), sessionId: id(2), isStaff: false },
};
const foreign: ChannelMessage = {
  id: 'foreign',
  serverId: 'server',
  channelId: 'channel',
  authorId: id(3),
  clientMessageId: 'client-foreign',
  sequence: 1,
  content: 'Mensaje anterior conservado',
  createdAt: '2026-10-20T00:00:00Z',
  own: false,
};

function blocks(overrides: Partial<UserBlocksAdapter> = {}): UserBlocksAdapter {
  return {
    list: vi.fn(async () => ({ blocks: [], nextCursor: null })),
    state: vi.fn(async () => false),
    block: vi.fn(async () => undefined),
    unblock: vi.fn(async () => undefined),
    ...overrides,
  };
}

function messages(): ChannelMessagesWithHistoryAdapter {
  return {
    loadHistory: vi.fn(async () => ({ messages: [foreign] })),
    connect: vi.fn(async (_context, listener) => {
      listener.onStatus('connected');
      return {
        send: vi.fn(),
        edit: vi.fn(),
        delete: vi.fn(),
        close: vi.fn(),
      };
    }),
  };
}

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

describe('Web user blocking', () => {
  it('opens from a message author, cancels accessibly, and only reports a confirmed block', async () => {
    const userBlocks = blocks({
      list: vi.fn(async () => ({
        blocks: [{ userId: id(3), blockedAt: '2026-10-20T00:00:00Z' }],
        nextCursor: null,
      })),
      state: vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true),
    });
    render(
      <UserBlocksProvider adapter={userBlocks}>
        <ChannelConversation
          serverName="Community"
          serverId="server"
          channelId="channel"
          channelName="general"
          adapter={messages()}
          back={vi.fn()}
        />
      </UserBlocksProvider>,
    );
    await screen.findByText(foreign.content!);
    const action = screen.getByRole('button', {
      name: 'Administrar contacto privado 1',
    });
    action.focus();
    fireEvent.click(action);
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('heading', {
      name: '¿Bloquear a Miembro?',
    });
    expect(
      within(dialog).getByRole('button', { name: 'Cancelar' }),
    ).toHaveFocus();
    fireEvent(dialog, new Event('cancel', { bubbles: true, cancelable: true }));
    expect(userBlocks.block).not.toHaveBeenCalled();
    expect(action).toHaveFocus();

    fireEvent.click(action);
    const confirmation = await screen.findByRole('dialog');
    fireEvent.click(
      await within(confirmation).findByRole('button', { name: 'Bloquear' }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(userBlocks.block).toHaveBeenCalledOnce();
    expect(userBlocks.state).toHaveBeenCalledTimes(2);
    expect(
      screen.getByText(
        'Bloqueaste a Miembro. No podrá iniciar contacto privado; los canales del servidor no cambian.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(foreign.content!)).toBeInTheDocument();
    expect(
      screen.getByRole('textbox', { name: 'Mensaje para #general' }),
    ).toBeEnabled();
  });

  it('lists an authoritative block and removes it after confirmed unblock', async () => {
    const userBlocks = blocks({
      list: vi
        .fn()
        .mockResolvedValueOnce({
          blocks: [{ userId: id(3), blockedAt: '2026-10-20T00:00:00Z' }],
          nextCursor: null,
        })
        .mockResolvedValueOnce({ blocks: [], nextCursor: null }),
      state: vi.fn(async () => false),
    });
    render(
      <UserBlocksProvider adapter={userBlocks}>
        <BlockedUsersPanel />
      </UserBlocksProvider>,
    );
    expect(await screen.findByText(id(3))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Desbloquear' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Desbloquear' }),
    );
    await waitFor(() =>
      expect(
        screen.getByText('No bloqueaste a ningún usuario.'),
      ).toBeInTheDocument(),
    );
    expect(userBlocks.unblock).toHaveBeenCalledOnce();
    expect(userBlocks.list).toHaveBeenCalledTimes(2);
  });

  it('does not duplicate a block while confirmation is pending', async () => {
    let finish!: () => void;
    const userBlocks = blocks({
      list: vi.fn(async () => ({
        blocks: [{ userId: id(3), blockedAt: '2026-10-20T00:00:00Z' }],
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
    render(
      <UserBlocksProvider adapter={userBlocks}>
        <ChannelConversation
          serverName="Community"
          serverId="server"
          channelId="channel"
          channelName="general"
          adapter={messages()}
          back={vi.fn()}
        />
      </UserBlocksProvider>,
    );
    await screen.findByText(foreign.content!);
    fireEvent.click(
      screen.getByRole('button', { name: 'Administrar contacto privado 1' }),
    );
    const dialog = await screen.findByRole('dialog');
    const confirm = await within(dialog).findByRole('button', {
      name: 'Bloquear',
    });
    fireEvent.click(confirm);
    const pending = within(dialog).getByRole('button', {
      name: 'Confirmando…',
    });
    fireEvent.click(pending);
    expect(pending).toBeDisabled();
    expect(userBlocks.block).toHaveBeenCalledOnce();
    await act(async () => finish());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('unblocks from chat and restores the message action without removing messages', async () => {
    const userBlocks = blocks({
      state: vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false),
    });
    render(
      <UserBlocksProvider adapter={userBlocks}>
        <ChannelConversation
          serverName="Community"
          serverId="server"
          channelId="channel"
          channelName="general"
          adapter={messages()}
          back={vi.fn()}
        />
      </UserBlocksProvider>,
    );
    await screen.findByText(foreign.content!);
    const action = screen.getByRole('button', {
      name: 'Administrar contacto privado 1',
    });
    action.focus();
    fireEvent.click(action);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(
      await within(dialog).findByRole('button', { name: 'Desbloquear' }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(userBlocks.unblock).toHaveBeenCalledOnce();
    expect(userBlocks.block).not.toHaveBeenCalled();
    expect(userBlocks.state).toHaveBeenCalledTimes(2);
    expect(action).toHaveFocus();
    expect(screen.getByText(foreign.content!)).toBeInTheDocument();
    expect(
      screen.getByText(
        'Desbloqueaste a Miembro. Puede volver a iniciar contacto privado.',
      ),
    ).toBeInTheDocument();
  });
});
