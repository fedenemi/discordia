import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  createGatewayServersAdapter,
  mockChannelMessagesAdapter,
  setAuthenticatedUser,
} from '@discordia/shared';
import { testRolesAdapter } from '../../test/rolesAdapter';
import { ServersScreen } from './ServersScreen';

const user = { displayName: 'Owner', email: 'owner@example.test' };
const server = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Community',
  icon_url: null,
  owner_membership_id: '22222222-2222-4222-8222-222222222222',
};
const channels = ['text', 'voice'].map((kind, index) => ({
  id: `channel-${index}`,
  server_id: server.id,
  name: kind === 'text' ? 'general' : 'general-voice',
  kind,
  created_at: '2026-10-13T18:00:00Z',
}));
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

beforeEach(() => {
  clearActiveSession();
  setAuthenticatedUser(user);
  window.history.replaceState(null, '', '/home#create');
});
afterEach(() => {
  cleanup();
  clearActiveSession();
});

it('navigates after a bootstrap acknowledgement and retries failed navigation with GET only', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(json({ server, channels }, 201))
    .mockRejectedValueOnce(new TypeError('private transport detail'))
    .mockResolvedValueOnce(
      json({
        server,
        categories: [],
        channels: channels.map((channel) => ({
          ...channel,
          category_id: null,
          topic: '',
          version: 3,
        })),
      }),
    );
  const adapter = createGatewayServersAdapter({
    apiBaseUrl: 'https://gateway.example.test',
    fetch,
    getAuthorization: () => ({ accessToken: 'test-token', userId: 'owner' }),
  });
  render(
    <ServersScreen
      user={user}
      profile={vi.fn()}
      logout={vi.fn()}
      logoutBusy={false}
      logoutError=""
      adapter={adapter}
      rolesAdapter={testRolesAdapter}
      messagesAdapter={mockChannelMessagesAdapter}
      refreshSession={vi.fn().mockResolvedValue(undefined)}
    />,
  );
  fireEvent.change(screen.getByLabelText('Nombre del servidor'), {
    target: { value: server.name },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Crear servidor' }));
  await screen.findByText('No pudimos comunicarnos con el servidor.');
  expect(window.location.hash).toBe(`#server/${server.id}`);
  expect(screen.queryByText(/reintentar la misma creación/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  await screen.findByRole('heading', { name: server.name });
  expect(screen.getByText('general')).toBeInTheDocument();
  expect(screen.getByText('general-voice')).toBeInTheDocument();
  expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual([
    'POST',
    'GET',
    'GET',
  ]);
});
