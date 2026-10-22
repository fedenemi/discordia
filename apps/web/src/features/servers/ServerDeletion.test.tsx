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
  ServerDeletionError,
  type ServerDeletionOperation,
  type ServerDeletionAdapter,
} from '@discordia/shared';
import {
  session,
  deferred,
} from '../../../../../packages/shared/src/notifications/unreadLive.test-support';
import {
  ServerDeletionProvider,
  ServerDeletionAction,
  ServerDeletionFeedback,
} from './ServerDeletion';
const id = '00000000-0000-4000-8000-000000000025';
const otherId = '00000000-0000-4000-8000-000000000026';
const memberId = '00000000-0000-4000-8000-000000000001';
const pending: ServerDeletionOperation = {
  serverId: id,
  deletionEventId: '00000000-0000-4000-8000-000000000302',
  accessVersion: '9007199254740993',
  requestedAt: '2026-10-19T21:00:00Z',
  status: 'pending',
  completedAt: null,
};
const completed: ServerDeletionOperation = {
  ...pending,
  status: 'completed',
  completedAt: '2026-10-19T21:00:08Z',
};
function services(restored: string[] = []) {
  const references = new Set(restored);
  const store = {
    read: vi.fn(async (user: string) =>
      user === session.identity.userId ? [...references] : [],
    ),
    remember: vi.fn(async (_user: string, server: string) => {
      references.add(server);
    }),
    forget: vi.fn(async (_user: string, server: string) => {
      references.delete(server);
    }),
  };
  const adapter = {
    ...mockServersAdapter,
    open: vi.fn(async () => ({
      id,
      name: 'Study group',
      ownerMembershipId: memberId,
      orderVersion: '1',
      categories: [],
      channels: [],
    })),
    membership: {
      current: vi.fn(async () => ({
        serverId: id,
        membershipId: memberId,
        isOwner: true,
      })),
      leave: vi.fn(),
    },
    deletion: {
      confirm: vi
        .fn<ServerDeletionAdapter['confirm']>()
        .mockResolvedValue(pending),
      status: vi
        .fn<ServerDeletionAdapter['status']>()
        .mockResolvedValue(pending),
    },
  };
  const terminal = vi.fn();
  const unavailable = vi.fn();
  return { adapter, store, terminal, unavailable, references };
}

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});
function setup(h = services()) {
  function tree(selected: string | undefined) {
    return (
      <ServerDeletionProvider
        selectedServerId={selected}
        adapter={h.adapter}
        store={h.store}
        onTerminal={h.terminal}
        onUnavailable={h.unavailable}
      >
        <ServerDeletionAction serverId={id} />
        <ServerDeletionFeedback />
      </ServerDeletionProvider>
    );
  }
  const view = render(tree(id));
  return {
    ...h,
    view,
    select: (selected: string | undefined) => view.rerender(tree(selected)),
  };
}
async function open() {
  fireEvent.click(screen.getByRole('button', { name: 'Eliminar servidor' }));
  await screen.findByRole('textbox');
}
function type(value: string) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value } });
}
function confirm() {
  fireEvent.click(
    screen.getByRole('button', { name: 'Confirmar eliminación' }),
  );
}
it.each(['', 'Different', 'study group'])(
  'sends nothing for canceled or mismatched confirmation %s',
  async (value) => {
    const h = setup();
    await open();
    type(value);
    confirm();
    await screen.findByRole('alert');
    expect(h.adapter.deletion.confirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(h.references.size).toBe(0);
  },
);
it.each(['member', 'administrator'])(
  'denies a current %s without ownership',
  async () => {
    const h = services();
    h.adapter.membership.current.mockResolvedValue({
      serverId: id,
      membershipId: otherId,
      isOwner: false,
    });
    setup(h);
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar servidor' }));
    await screen.findByText(
      'Solo el propietario actual puede eliminar el servidor.',
    );
    expect(
      screen.queryByRole('button', { name: 'Confirmar eliminación' }),
    ).toBeNull();
    expect(h.adapter.deletion.confirm).not.toHaveBeenCalled();
  },
);
it('keeps the dialog locked and admits only one POST, then keeps pending outside detail', async () => {
  const response = deferred<ServerDeletionOperation>();
  const h = services();
  h.adapter.deletion.confirm.mockReturnValue(response.promise);
  setup(h);
  await open();
  type('Study group');
  confirm();
  confirm();
  await waitFor(() =>
    expect(h.adapter.deletion.confirm).toHaveBeenCalledTimes(1),
  );
  expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled();
  fireEvent(
    screen.getByRole('dialog'),
    new Event('cancel', { cancelable: true }),
  );
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  await act(async () => response.resolve(pending));
  await screen.findByText('Servidor eliminado; limpieza pendiente.');
  expect(h.references.has(id)).toBe(true);
  expect(h.terminal).toHaveBeenCalledExactlyOnceWith(pending);
  expect(getActiveSession()?.identity).toEqual(session.identity);
  expect(h.adapter.deletion.status).not.toHaveBeenCalled();
  h.adapter.deletion.status.mockResolvedValue(completed);
  fireEvent.click(
    screen.getByRole('button', { name: 'Comprobar eliminación' }),
  );
  await screen.findByText('Servidor eliminado. Limpieza completada.');
  expect(h.terminal).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(h.references.has(id)).toBe(false));
});
it('blocks POST when recovery storage fails and preserves editable context', async () => {
  const h = services();
  h.store.remember.mockRejectedValue(new Error('storage'));
  setup(h);
  await open();
  type('Study group');
  confirm();
  await screen.findByText(
    'No pudimos guardar la referencia de recuperación. No se solicitó la eliminación.',
  );
  expect(h.adapter.deletion.confirm).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox')).toHaveValue('Study group');
});
it('recovers a lost response by GET without repeating POST', async () => {
  const h = services();
  h.adapter.deletion.confirm.mockRejectedValue(new Error('lost response'));
  setup(h);
  await open();
  type('Study group');
  confirm();
  await screen.findByText(
    'No pudimos confirmar la eliminación. Comprobá su estado antes de volver a intentarlo.',
  );
  h.adapter.deletion.status.mockRejectedValueOnce(
    new ServerDeletionError('recovery_unavailable'),
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Comprobar eliminación' }),
  );
  await screen.findByText(
    'No pudimos comprobar la eliminación. Intentá comprobarla nuevamente.',
  );
  expect(h.terminal).not.toHaveBeenCalled();
  h.adapter.deletion.status.mockResolvedValue(completed);
  fireEvent.click(
    screen.getByRole('button', { name: 'Comprobar eliminación' }),
  );
  await screen.findByText('Servidor eliminado. Limpieza completada.');
  expect(h.adapter.deletion.confirm).toHaveBeenCalledTimes(1);
});
it('keeps manual recovery outside a canceled uncertain dialog without reload', async () => {
  const h = services();
  h.adapter.deletion.confirm.mockRejectedValue(new Error('lost'));
  setup(h);
  await open();
  type('Study group');
  confirm();
  await screen.findByText(
    'No pudimos confirmar la eliminación. Comprobá su estado antes de volver a intentarlo.',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(
    screen.getByRole('button', { name: 'Comprobar eliminación' }),
  ).toBeVisible();
  expect(h.adapter.deletion.status).not.toHaveBeenCalled();
  h.adapter.deletion.status.mockResolvedValue(pending);
  fireEvent.click(
    screen.getByRole('button', { name: 'Comprobar eliminación' }),
  );
  await screen.findByText('Servidor eliminado; limpieza pendiente.');
  expect(h.adapter.deletion.confirm).toHaveBeenCalledTimes(1);
});
it('loads same-account references without requests and hides them on account change', async () => {
  const h = setup(services([id]));
  await screen.findByRole('button', { name: 'Comprobar eliminación' });
  expect(h.adapter.deletion.status).not.toHaveBeenCalled();
  expect(h.adapter.deletion.confirm).not.toHaveBeenCalled();
  await act(async () =>
    setActiveSession({
      ...session,
      identity: { ...session.identity, userId: otherId, sessionId: otherId },
    }),
  );
  expect(
    screen.queryByRole('button', { name: 'Comprobar eliminación' }),
  ).toBeNull();
  expect(h.adapter.deletion.status).not.toHaveBeenCalled();
});
it('retires a sent request on navigation and ignores its late acceptance', async () => {
  const response = deferred<ServerDeletionOperation>();
  const h = services();
  h.adapter.deletion.confirm.mockReturnValue(response.promise);
  const screenView = setup(h);
  await open();
  type('Study group');
  confirm();
  await waitFor(() =>
    expect(h.adapter.deletion.confirm).toHaveBeenCalledTimes(1),
  );
  screenView.select(otherId);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await act(async () => response.resolve(pending));
  expect(h.terminal).not.toHaveBeenCalled();
  expect(h.references.has(id)).toBe(true);
  fireEvent.click(
    screen.getByRole('button', { name: 'Comprobar eliminación' }),
  );
  await screen.findByText('Servidor eliminado; limpieza pendiente.');
  expect(h.terminal).toHaveBeenCalledExactlyOnceWith(pending);
});
it('does not downgrade known acceptance after a conflicting status', async () => {
  const h = setup();
  await open();
  type('Study group');
  confirm();
  await screen.findByText('Servidor eliminado; limpieza pendiente.');
  h.adapter.deletion.status.mockResolvedValue({
    ...completed,
    deletionEventId: otherId,
  });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(
    screen.getByRole('button', { name: 'Comprobar eliminación' }),
  );
  await screen.findByText(
    'No pudimos comprobar la eliminación. Intentá comprobarla nuevamente.',
  );
  expect(
    screen.getByText('Servidor eliminado; limpieza pendiente.'),
  ).toBeInTheDocument();
  expect(h.references.has(id)).toBe(true);
});

it('withdraws inaccessible content on owner-read denial without claiming deletion', async () => {
  const h = services();
  h.adapter.deletion.confirm.mockRejectedValue(
    new ServerDeletionError('server_unavailable'),
  );
  setup(h);
  await open();
  type('Study group');
  confirm();
  await waitFor(() =>
    expect(h.unavailable).toHaveBeenCalledExactlyOnceWith(id),
  );
  expect(h.terminal).not.toHaveBeenCalled();
});
it('retires confirmation when the workspace becomes inactive', async () => {
  const h = setup();
  await open();
  type('Study group');
  h.select(undefined);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(h.adapter.deletion.confirm).not.toHaveBeenCalled();
  expect(h.references.size).toBe(0);
});
it('contains a synchronous recovery-store read failure without changing login', async () => {
  const h = services();
  h.store.read.mockImplementationOnce(() => {
    throw new Error('storage');
  });
  setup(h);
  await screen.findByText('No pudimos cargar las referencias de eliminación.');
  expect(getActiveSession()?.identity).toEqual(session.identity);
  expect(h.adapter.deletion.status).not.toHaveBeenCalled();
});
it('preserves confirmation across renewal of the same logical session', async () => {
  const h = setup();
  await open();
  type('Study group');
  await act(async () =>
    setActiveSession({ ...session, accessToken: 'renewed-test-token' }),
  );
  expect(screen.getByRole('textbox')).toHaveValue('Study group');
  expect(h.adapter.open).toHaveBeenCalledTimes(1);
  expect(h.adapter.deletion.confirm).not.toHaveBeenCalled();
});

it('retires a recovery read when navigation changes and preserves its UUID', async () => {
  const response = deferred<ServerDeletionOperation>();
  const restored = deferred<string[]>();
  const h = services([id]);
  h.store.read.mockReturnValue(restored.promise);
  h.adapter.deletion.status.mockReturnValue(response.promise);
  const current = setup(h);
  expect(
    screen.queryByRole('button', { name: 'Comprobar eliminación' }),
  ).toBeNull();
  expect(h.adapter.deletion.status).not.toHaveBeenCalled();
  // Flush restored-card mounting, including the intent's passive mount effect,
  // before clicking. DOM discovery alone can precede that lifecycle in jsdom.
  await act(async () => restored.resolve([id]));
  fireEvent.click(
    screen.getByRole('button', { name: 'Comprobar eliminación' }),
  );
  expect(h.adapter.deletion.status).toHaveBeenCalledTimes(1);
  const [checkedId, signal] = h.adapter.deletion.status.mock.calls[0];
  expect(checkedId).toBe(id);
  expect(signal.aborted).toBe(false);
  current.select(otherId);
  expect(signal.aborted).toBe(true);
  await act(async () => response.resolve(pending));
  expect(h.terminal).not.toHaveBeenCalled();
  expect(h.references.has(id)).toBe(true);
  expect(h.adapter.deletion.confirm).not.toHaveBeenCalled();
});
