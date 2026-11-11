import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  getActiveSession,
  setActiveSession,
  NotificationSessionProvider,
  mockServersAdapter,
  type ChannelMessagesWithHistoryAdapter,
  type ServerDetail,
  type ServersAdapter,
} from '@discordia/shared';
import {
  session,
  liveHarness,
} from '../../../../../packages/shared/src/notifications/unreadLive.test-support';
import { testRolesAdapter } from '../../test/rolesAdapter';
import { ServersScreen } from './ServersScreen';
import { initialVoiceState } from '../voice/VoiceSession';

const calls = vi.hoisted(() => ({
  rooms: [] as { leave: ReturnType<typeof vi.fn> }[],
}));
vi.mock('../voice/voiceRoom', () => ({
  WebVoiceRoom: class {
    constructor(private options: { onChange: (value: unknown) => void }) {
      calls.rooms.push(this);
    }
    join = vi.fn(async () =>
      this.options.onChange({ ...initialVoiceState, status: 'connecting' }),
    );
    leave = vi.fn();
  },
}));
const id = '10000000-0000-4000-8000-000000000001';
const server: ServerDetail = {
  id,
  name: 'La Taberna',
  ownerMembershipId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  orderVersion: '1',
  categories: [],
  channels: [
    {
      id: '11000000-0000-4000-8000-000000000001',
      name: 'general',
      kind: 'text',
      position: 0,
      version: 1,
    },
    {
      id: '11000000-0000-4000-8000-000000000002',
      name: 'Sala',
      kind: 'voice',
      position: 1,
      version: 1,
    },
  ],
};
beforeEach(() => {
  calls.rooms.length = 0;
  setActiveSession(session);
  window.history.replaceState(null, '', `/home#server/${id}`);
});
afterEach(() => {
  cleanup();
  clearActiveSession();
});
function setup() {
  let present = true;
  const signals: AbortSignal[] = [];
  const live = liveHarness();
  const adapter: ServersAdapter = {
    ...mockServersAdapter,
    list: vi.fn(async () => ({
      servers: present ? [server] : [],
      nextCursor: null,
    })),
    open: vi.fn(async () => server),
    navigationLive: {
      connect: vi.fn((_id, _listener, signal) => {
        signals.push(signal);
      }),
    },
    membership: {
      current: vi.fn(async () =>
        present
          ? {
              serverId: id,
              membershipId: 'membership-incarnation',
              isOwner: false,
            }
          : null,
      ),
      leave: vi.fn(async () => {
        present = false;
      }),
    },
  };
  const close = vi.fn();
  const messages: ChannelMessagesWithHistoryAdapter = {
    loadHistory: async () => ({ messages: [] }),
    connect: vi.fn(async (_context, listener) => {
      listener.onStatus('connected');
      return { send: vi.fn(), close };
    }),
  };
  const rememberServer = vi.fn();
  const view = render(
    <NotificationSessionProvider
      adapter={{
        readServer: async () => ({
          serverId: id,
          hasUnread: false,
          unreadChannelIds: [],
        }),
      }}
      liveAdapter={live.adapter}
    >
      <ServersScreen
        user={{ email: 'member@example.test', displayName: 'Member' }}
        profile={vi.fn()}
        logout={vi.fn()}
        logoutBusy={false}
        logoutError=""
        refreshSession={vi.fn()}
        adapter={adapter}
        rolesAdapter={testRolesAdapter}
        messagesAdapter={messages}
        rememberServer={rememberServer}
      />
    </NotificationSessionProvider>,
  );
  return { adapter, signals, live, close, messages, rememberServer, view };
}
async function leave() {
  fireEvent.click(
    await screen.findByRole('button', { name: 'Salir del servidor' }),
  );
  fireEvent.click(
    await screen.findByRole('button', { name: 'Confirmar salida' }),
  );
  await screen.findByText('Ya no formás parte de este servidor.');
}
it('withdraws chat, navigation and unread scopes, keeps login, and does not restore an old route', async () => {
  const h = setup();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Abrir canal general' }),
  );
  await screen.findByText('Conectado');
  await waitFor(() =>
    expect(h.live.attempts[0]?.connection.setScopes).toHaveBeenLastCalledWith(
      [id],
      expect.any(String),
    ),
  );
  await leave();
  await waitFor(() => expect(h.close).toHaveBeenCalledTimes(1));
  expect(h.signals.length).toBeGreaterThan(0);
  expect(h.signals.every((signal) => signal.aborted)).toBe(true);
  expect(h.live.attempts[0].connection.setScopes).toHaveBeenLastCalledWith(
    [],
    expect.any(String),
  );
  expect(h.rememberServer).toHaveBeenLastCalledWith(undefined);
  expect(getActiveSession()?.identity).toEqual(session.identity);
  await waitFor(() => expect(h.adapter.list).toHaveBeenCalledTimes(2));
  expect(
    screen.queryByRole('button', { name: /Ir a La Taberna/ }),
  ).not.toBeInTheDocument();
  window.history.replaceState(
    null,
    '',
    `/home#server/${id}/channel/${server.channels[0].id}`,
  );
  act(() => window.dispatchEvent(new PopStateEvent('popstate')));
  expect(
    screen.queryByLabelText('Mensaje para #general'),
  ).not.toBeInTheDocument();
  expect(h.messages.connect).toHaveBeenCalledTimes(1);
  expect(window.location.hash).toBe('');
  // A new mount loads membership-backed navigation again, without local tombstones.
  h.view.unmount();
  window.history.replaceState(null, '', '/home');
  const reloaded = render(
    <ServersScreen
      user={{ email: 'member@example.test', displayName: 'Member' }}
      profile={vi.fn()}
      logout={vi.fn()}
      logoutBusy={false}
      logoutError=""
      refreshSession={vi.fn()}
      adapter={h.adapter}
      rolesAdapter={testRolesAdapter}
      messagesAdapter={h.messages}
    />,
  );
  await waitFor(() => expect(h.adapter.list).toHaveBeenCalledTimes(3));
  expect(
    screen.queryByRole('button', { name: /Ir a La Taberna/ }),
  ).not.toBeInTheDocument();
  reloaded.unmount();
});
it('explicitly stops a voice call that survives ordinary workspace navigation', async () => {
  setup();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Abrir canal de voz Sala' }),
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Unirme a voz' }));
  expect(calls.rooms).toHaveLength(1);
  await leave();
  expect(calls.rooms[0].leave).toHaveBeenCalledTimes(1);
});
