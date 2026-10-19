import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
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
  let detailReads = 0;
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(async (url, init) => {
      if (init?.method === 'POST') return json({ server, channels }, 201);
      if (!String(url).endsWith(`/servers/${server.id}`))
        return json({ servers: [server], next_cursor: null });
      if (++detailReads === 1) throw new TypeError('private transport detail');
      return json({
        server,
        order_version: '1',
        categories: [],
        channels: channels.map((channel, position) => ({
          ...channel,
          category_id: null,
          topic: '',
          position,
          version: 3,
        })),
      });
    });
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
  fireEvent.click(await screen.findByRole('button', { name: 'Reintentar' }));
  await waitFor(() => expect(detailReads).toBe(2));
  await screen.findByRole('heading', { name: server.name });
  expect(screen.getByText('general')).toBeInTheDocument();
  expect(screen.getByText('general-voice')).toBeInTheDocument();
  expect(
    fetch.mock.calls.filter(([, init]) => init?.method === 'POST'),
  ).toHaveLength(1);
  expect(detailReads).toBe(2);
});
