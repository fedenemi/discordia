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
  setActiveSession,
  getActiveSession,
  mockServersAdapter,
  NotificationSessionProvider,
  type ServersAdapter,
  type ServerDetail,
  type ServerDeletionOperation,
  type NavigationLiveListener,
} from '@discordia/shared';
import {
  session,
  liveHarness,
} from '../../../../../packages/shared/src/notifications/unreadLive.test-support';
import { testRolesAdapter } from '../../test/rolesAdapter';
import { ServersScreen } from './ServersScreen';
import { initialVoiceState } from '../voice/VoiceSession';
const rooms = vi.hoisted(() => ({
  current: [] as { leave: ReturnType<typeof vi.fn> }[],
}));
vi.mock('../voice/voiceRoom', () => ({
  WebVoiceRoom: class {
    constructor(private options: { onChange: (state: unknown) => void }) {
      rooms.current.push(this);
    }
    join = vi.fn(async () =>
      this.options.onChange({ ...initialVoiceState, status: 'microphone' }),
    );
    leave = vi.fn();
  },
}));
const a = '00000000-0000-4000-8000-000000000025';
const b = '00000000-0000-4000-8000-000000000026';
const owner = '00000000-0000-4000-8000-000000000001';
function community(id: string, name: string): ServerDetail {
  return {
    id,
    name,
    ownerMembershipId: owner,
    orderVersion: '1',
    categories: [],
    channels: [
      {
        id: id.replace('00000000-', '10000000-'),
        name: 'general',
        kind: 'text',
        position: 0,
        version: 1,
      },
      {
        id: id.replace('00000000-', '20000000-'),
        name: 'Voice',
        kind: 'voice',
        position: 1,
        version: 1,
      },
    ],
  };
}
const first = community(a, 'Delete A');
const second = community(b, 'Keep B');
const pending: ServerDeletionOperation = {
  serverId: a,
  deletionEventId: '00000000-0000-4000-8000-000000000302',
  accessVersion: '9007199254740993',
  requestedAt: '2026-10-19T21:00:00Z',
  status: 'pending',
  completedAt: null,
};
beforeEach(() => {
  setActiveSession(session);
  rooms.current = [];
});
afterEach(() => {
  cleanup();
  clearActiveSession();
});
function setup(selected = first, references: string[] = []) {
  window.history.replaceState(null, '', `/home#server/${selected.id}`);
  const watches: {
    id: string;
    listener: NavigationLiveListener;
    signal: AbortSignal;
  }[] = [];
  const adapter: ServersAdapter = {
    ...mockServersAdapter,
    list: vi.fn(async () => ({ servers: [first, second], nextCursor: null })),
    open: vi.fn(async (id) => (id === a ? first : second)),
    membership: {
      current: vi.fn(async (id) => ({
        serverId: id,
        membershipId: owner,
        isOwner: true,
      })),
      leave: vi.fn(),
    },
    navigationLive: {
      connect: (id, listener, signal) => {
        watches.push({ id, listener, signal });
      },
    },
    deletion: {
      confirm: vi.fn(async () => pending),
      status: vi.fn(async () => pending),
    },
  };
  const live = liveHarness();
  const closed = new Map<string, ReturnType<typeof vi.fn>>();
  const messages = {
    loadHistory: vi.fn(async () => ({ messages: [] })),
    connect: vi.fn(
      async (
        context: { serverId: string },
        listener: { onStatus: (s: 'connected') => void },
      ) => {
        const close = vi.fn();
        closed.set(context.serverId, close);
        listener.onStatus('connected');
        return { send: vi.fn(), close };
      },
    ),
  };
  const store = {
    read: async () => references,
    remember: vi.fn(async () => {}),
    forget: vi.fn(async () => {}),
  };
  const remember = vi.fn();
  render(
    <NotificationSessionProvider
      liveAdapter={live.adapter}
      adapter={{
        readServer: async (id) => ({
          serverId: id,
          hasUnread: false,
          unreadChannelIds: [],
        }),
      }}
    >
      <ServersScreen
        user={{ email: 'owner@example.test', displayName: 'Owner' }}
        profile={vi.fn()}
        logout={vi.fn()}
        logoutBusy={false}
        logoutError=""
        refreshSession={vi.fn()}
        adapter={adapter}
        rolesAdapter={testRolesAdapter}
        messagesAdapter={messages}
        rememberServer={remember}
        deletionRecoveryStore={store}
      />
    </NotificationSessionProvider>,
  );
  return { adapter, watches, closed, live, remember };
}
async function deleteSelected() {
  fireEvent.click(
    await screen.findByRole('button', { name: 'Administrar servidor' }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Eliminar servidor' }));
  fireEvent.click(
    screen.getAllByRole('button', { name: 'Eliminar servidor' }).at(-1)!,
  );
  fireEvent.change(await screen.findByRole('textbox'), {
    target: { value: 'Delete A' },
  });
  fireEvent.click(
    screen.getByRole('button', { name: 'Confirmar eliminación' }),
  );
  await screen.findByText('Servidor eliminado; limpieza pendiente.');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}
it('withdraws only deleted chat/navigation/scopes and rejects old routes and stale discovery', async () => {
  const h = setup();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Abrir canal general' }),
  );
  await screen.findByText('Conectado');
  await deleteSelected();
  expect(h.closed.get(a)).toHaveBeenCalledTimes(1);
  expect(
    h.watches.filter((w) => w.id === a).every((w) => w.signal.aborted),
  ).toBe(true);
  expect(h.remember).toHaveBeenLastCalledWith(undefined);
  expect(getActiveSession()?.identity).toEqual(session.identity);
  await waitFor(() => expect(h.adapter.list).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('button', { name: /Ir a Delete A/ })).toBeNull();
  expect(
    screen.getByRole('button', { name: /Ir a Keep B/ }),
  ).toBeInTheDocument();
  const reads = vi.mocked(h.adapter.open).mock.calls.length;
  window.history.replaceState(
    null,
    '',
    `/home#server/${a}/channel/${first.channels[0].id}`,
  );
  act(() => window.dispatchEvent(new PopStateEvent('popstate')));
  expect(window.location.hash).toBe('');
  expect(vi.mocked(h.adapter.open).mock.calls.length).toBe(reads);
  expect(h.live.attempts.at(-1)?.connection.setScopes).toHaveBeenLastCalledWith(
    [b],
    expect.any(String),
  );
});
it('stops the deleted server microphone attempt through its existing voice owner', async () => {
  setup();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Abrir canal de voz Voice' }),
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Unirme a voz' }));
  expect(rooms.current).toHaveLength(1);
  await deleteSelected();
  expect(rooms.current[0].leave).toHaveBeenCalledTimes(1);
});
it('recovers A while viewing and calling B without replacing B or its call', async () => {
  const h = setup(second, [a]);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Abrir canal de voz Voice' }),
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Unirme a voz' }));
  const route = window.location.hash;
  fireEvent.click(
    await screen.findByRole('button', { name: 'Comprobar eliminación' }),
  );
  await screen.findByText('Servidor eliminado; limpieza pendiente.');
  expect(window.location.hash).toBe(route);
  expect(rooms.current[0].leave).not.toHaveBeenCalled();
  expect(h.remember).not.toHaveBeenCalledWith(undefined);
  expect(h.adapter.deletion!.confirm).not.toHaveBeenCalled();
  expect(getActiveSession()?.identity).toEqual(session.identity);
});
it.each(['server_deleted', 'forbidden'] as const)(
  'handles remote %s without discovering another requester operation',
  async (reason) => {
    const h = setup();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Abrir canal general' }),
    );
    await screen.findByText('Conectado');
    const watch = h.watches.find((w) => w.id === a)!;
    act(() => watch.listener.failed(true, reason));
    await screen.findByText(
      reason === 'server_deleted'
        ? 'Este servidor fue eliminado.'
        : 'Este servidor ya no está disponible.',
    );
    expect(h.closed.get(a)).toHaveBeenCalledTimes(1);
    expect(h.adapter.deletion!.status).not.toHaveBeenCalled();
    expect(h.adapter.deletion!.confirm).not.toHaveBeenCalled();
    expect(
      screen.queryByText('Servidor eliminado. Limpieza completada.'),
    ).toBeNull();
    expect(getActiveSession()?.identity).toEqual(session.identity);
  },
);
