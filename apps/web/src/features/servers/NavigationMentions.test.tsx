import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ActionToastProvider,
  useActionToasts,
  type ServerDetail,
  type ServerUnreadSnapshot,
} from '@discordia/shared';
import { ChannelGroups } from './ChannelGroups';
import { ToastViewport } from '../../components/ui/ActionToast';
import { useEffect } from 'react';

afterEach(cleanup);

const server: ServerDetail = {
  id: '10000000-0000-4000-8000-000000000001',
  name: 'Servidor Test',
  ownerMembershipId: 'member-1',
  orderVersion: '1',
  categories: [],
  channels: [
    {
      id: '20000000-0000-4000-8000-000000000001',
      name: 'general',
      kind: 'text',
      position: 0,
      version: 1,
    },
  ],
};

describe('Navigation Mentions (Web)', () => {
  it('displays @ badge and accessible label for channel with pending mentions', () => {
    const unreadWithMention: ServerUnreadSnapshot = {
      serverId: server.id,
      hasUnread: true,
      unreadChannelIds: [server.channels[0].id],
      mentionState: {
        membershipId: 'member-1',
        channelSequences: { [server.channels[0].id]: '42' },
      },
    };

    render(
      <ChannelGroups
        server={server}
        unread={unreadWithMention}
        adapter={{} as any}
        openChannel={vi.fn()}
        onDelete={vi.fn()}
        onEdit={vi.fn()}
        reordered={vi.fn()}
      />,
    );

    // Accessible button label includes "menciones pendientes"
    const channelButton = screen.getByRole('button', {
      name: 'Abrir canal general, menciones pendientes',
    });
    expect(channelButton).toBeInTheDocument();

    // Mention badge with @ and label "Menciones pendientes"
    const badge = screen.getByLabelText('Menciones pendientes');
    expect(badge).toBeInTheDocument();
    expect(badge.textContent).toBe('@');
    expect(badge.className).toContain('channel-mention-badge');
  });

  it('displays ordinary unread badge when there are unread messages but no mention', () => {
    const unreadNoMention: ServerUnreadSnapshot = {
      serverId: server.id,
      hasUnread: true,
      unreadChannelIds: [server.channels[0].id],
    };

    render(
      <ChannelGroups
        server={server}
        unread={unreadNoMention}
        adapter={{} as any}
        openChannel={vi.fn()}
        onDelete={vi.fn()}
        onEdit={vi.fn()}
        reordered={vi.fn()}
      />,
    );

    const channelButton = screen.getByRole('button', {
      name: 'Abrir canal general, sin leer',
    });
    expect(channelButton).toBeInTheDocument();
    expect(screen.getByText('Sin leer')).toBeInTheDocument();
    expect(screen.queryByLabelText('Menciones pendientes')).toBeNull();
  });

  it('renders ActionToast with distinct @ icon and class for notification-mention', () => {
    function ToastTrigger() {
      const toasts = useActionToasts();
      useEffect(() => {
        toasts?.publish('Te mencionaron', 'success', 'notification-mention');
      }, [toasts]);
      return null;
    }

    render(
      <ActionToastProvider>
        <ToastTrigger />
        <ToastViewport />
      </ActionToastProvider>,
    );

    expect(screen.getByText('Te mencionaron')).toBeInTheDocument();
    const icon = screen.getByText('@');
    expect(icon).toBeInTheDocument();
    expect(icon.closest('.action-toast')).toHaveClass(
      'action-toast--notification-mention',
    );
  });
});
