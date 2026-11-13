import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  ConnectedNotificationCenter,
  NotificationCenterEntry,
} from './ConnectedNotificationCenter';

const fixture = vi.hoisted(() => ({
  mention: {
    kind: 'mention' as const,
    id: 'm',
    serverId: 'server',
    channelId: 'channel',
    sequence: '1',
    createdAt: '2026-11-09T12:00:00Z',
  },
  direct: {
    kind: 'direct' as const,
    id: 'd',
    conversationId: 'conversation',
    authorId: 'author',
    sequence: '2',
    createdAt: '2026-11-08T12:00:00Z',
  },
  select: vi.fn(),
  refresh: vi.fn(),
  loadMore: vi.fn(),
}));
vi.mock('../../core/config', () => ({
  loadWebConfig: () => ({ apiBaseUrl: 'https://gateway.test' }),
  loadWebPushConfig: () => undefined,
}));
vi.mock('@discordia/shared', async (original) => ({
  ...(await original<typeof import('@discordia/shared')>()),
  createGatewayNotificationHistoryAdapter: vi.fn(() => ({})),
  useNotificationHistory: () => ({
    items: [fixture.mention, fixture.direct],
    loading: false,
    error: null,
    hasMore: false,
    refresh: fixture.refresh,
    loadMore: fixture.loadMore,
  }),
  useOptionalDirectSession: () => ({ select: fixture.select }),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.history.replaceState(null, '', '/home');
});

it('offers the center even in the collapsed rail', () => {
  const close = vi.fn();
  render(<NotificationCenterEntry expanded={false} close={close} />);
  fireEvent.click(
    screen.getByRole('button', { name: 'Centro de notificaciones' }),
  );
  expect(close).toHaveBeenCalledOnce();
  expect(window.location.hash).toBe('#notifications');
});

it('opens the current channel or selects the DM author without private IDs in the URL', () => {
  const navigate = vi.fn();
  render(<ConnectedNotificationCenter navigate={navigate} />);
  fireEvent.click(screen.getByRole('button', { name: 'Abrir mención' }));
  expect(navigate).toHaveBeenCalledWith('server/server/channel/channel');
  fireEvent.click(
    screen.getByRole('button', { name: 'Abrir mensaje directo' }),
  );
  expect(fixture.select).toHaveBeenCalledWith({
    userId: 'author',
    name: 'Usuario',
  });
  expect(navigate).toHaveBeenLastCalledWith('direct');
  expect(fixture.refresh).not.toHaveBeenCalled();
});
