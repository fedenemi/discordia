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
  ModerationError,
  setActiveSession,
  type ChannelMessage,
  type ChannelMessagesWithHistoryAdapter,
} from '@discordia/shared';
import {
  adapterFixture,
  channelId,
  messageId,
  serverId,
  session,
  userId,
} from '../../../../../packages/shared/src/moderation/testFixtures';
import { ChannelConversation } from './ChannelConversation';

const message: ChannelMessage = {
  id: messageId,
  serverId,
  channelId,
  authorId: userId,
  clientMessageId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  sequence: 7,
  content: 'Visible confirmed message',
  createdAt: '2026-11-08T12:00:00Z',
  own: false,
};

function show(moderation = adapterFixture()) {
  const messages: ChannelMessagesWithHistoryAdapter = {
    loadHistory: vi.fn(async () => ({ messages: [message] })),
    connect: vi.fn(async (_context, listener) => {
      listener.onStatus('connected');
      return { send: vi.fn(), close: vi.fn() };
    }),
  };
  render(
    <ChannelConversation
      serverName="Community"
      serverId={serverId}
      channelId={channelId}
      channelName="general"
      adapter={messages}
      moderationAdapter={moderation}
      profileNamesReader={vi.fn(async () => new Map([[userId, 'Alex']]))}
      back={vi.fn()}
    />,
  );
  return moderation;
}

beforeEach(() => {
  setActiveSession(session);
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});
afterEach(() => {
  cleanup();
  clearActiveSession();
});

describe('Web moderation report actions', () => {
  it('confirms a message report, keeps the draft/history, and sends one idempotent command', async () => {
    const moderation = show();
    await screen.findByText(message.content!);
    const draft = screen.getByLabelText('Mensaje para #general');
    fireEvent.change(draft, { target: { value: 'Preserved draft' } });
    const action = screen.getByRole('button', { name: 'Reportar mensaje 7' });
    action.focus();
    fireEvent.click(action);
    expect(
      screen.getByRole('dialog', { name: 'Confirmar reporte' }),
    ).toBeVisible();
    fireEvent.change(screen.getByLabelText('Motivo'), {
      target: { value: '  Inappropriate behavior  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar reporte' }));
    await screen.findByText(/Reporte enviado/);
    expect(moderation.createReport).toHaveBeenCalledTimes(1);
    expect(vi.mocked(moderation.createReport!).mock.calls[0][1]).toMatchObject({
      target: { type: 'message', channelId, messageId },
      reason: 'Inappropriate behavior',
    });
    expect(screen.getByText(message.content!)).toBeInTheDocument();
    expect(draft).toHaveValue('Preserved draft');
    await waitFor(() => expect(action).toHaveFocus());
  });

  it('cancels a user report and presents a duplicate without claiming success', async () => {
    const moderation = show();
    await screen.findByText(message.content!);
    fireEvent.click(screen.getByRole('button', { name: 'Reportar usuario 7' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(moderation.createReport).not.toHaveBeenCalled();

    vi.mocked(moderation.createReport!).mockRejectedValueOnce(
      new ModerationError('report_already_pending'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reportar usuario 7' }));
    fireEvent.change(screen.getByLabelText('Motivo'), {
      target: { value: 'Repeated report' },
    });
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Enviar reporte' })),
    );
    expect(await screen.findByText(/reporte pendiente/)).toHaveAttribute(
      'role',
      'alert',
    );
    expect(screen.queryByText(/Reporte enviado/)).toBeNull();
    expect(vi.mocked(moderation.createReport!).mock.calls[0][1].target).toEqual(
      {
        type: 'user',
        userId,
      },
    );
  });
});
