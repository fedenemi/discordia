import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ServerDetail } from '@discordia/shared';
import { NotificationMutes } from './NotificationMutes';
const state = vi.hoisted(() => ({
  available: true,
  pending: false,
  error: '',
  refresh: vi.fn(),
  setMuted: vi.fn(),
  setPreference: vi.fn(),
  preferencesAvailable: true,
  alertState: {
    preferences: { server: 'mentions', channels: { text: 'all' } } as {
      server: string;
      channels: Record<string, string>;
    },
    serverMuted: true,
    mutedChannelIds: [] as string[],
  },
}));
vi.mock('@discordia/shared', () => ({ useNotificationMutes: () => state }));
const server: ServerDetail = {
  id: 'server',
  name: 'Test server',
  ownerMembershipId: 'member',
  orderVersion: '1',
  categories: [],
  channels: [
    { id: 'text', name: 'general', kind: 'text', position: 0, version: 1 },
    { id: 'voice', name: 'Voz', kind: 'voice', position: 1, version: 1 },
  ],
};
afterEach(() => {
  cleanup();
  state.pending = false;
  state.error = '';
  state.setMuted.mockClear();
});
it('offers personal server and text-channel switches while explaining server priority', () => {
  render(<NotificationMutes server={server} />);
  fireEvent.click(screen.getByLabelText('Silenciar servidor'));
  expect(state.setMuted).toHaveBeenCalledWith(undefined, false);
  fireEvent.click(screen.getByLabelText('Silenciar canal general'));
  expect(state.setMuted).toHaveBeenCalledWith('text', true);
  expect(
    screen.getByText('El servidor silenciado incluye todos sus canales.'),
  ).toBeTruthy();
  expect(screen.queryByLabelText('Silenciar canal Voz')).toBeNull();
});
it('disables writes while pending and exposes save failures', () => {
  state.pending = true;
  state.error = 'No pudimos confirmar el cambio.';
  render(<NotificationMutes server={server} />);
  expect(
    (screen.getByLabelText('Silenciar servidor') as HTMLInputElement).disabled,
  ).toBe(true);
  expect(screen.getByRole('alert', { hidden: true }).textContent).toContain(
    'No pudimos confirmar',
  );
});

it('offers server modes and independent channel inheritance without optimistic mutation', () => {
  render(<NotificationMutes server={server} />);
  fireEvent.change(screen.getByLabelText('Avisos del servidor'), {
    target: { value: 'none' },
  });
  expect(state.setPreference).toHaveBeenCalledWith(undefined, 'none');
  fireEvent.change(screen.getByLabelText('Avisos del canal general'), {
    target: { value: 'inherit' },
  });
  expect(state.setPreference).toHaveBeenCalledWith('text', null);
  expect(
    (screen.getByLabelText('Avisos del servidor') as HTMLSelectElement).value,
  ).toBe('mentions');
});
