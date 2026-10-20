import { act } from 'react';
import { createRoot, type Root } from 'test-renderer';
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
vi.mock('expo-router', () => ({
  router: { replace: vi.fn() },
  useGlobalSearchParams: () => ({}),
  usePathname: () => '/home',
}));
vi.mock('../../core/mobileServersAdapter', () => ({ mobileServersAdapter: {} }));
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
      confirm: vi.fn<ServerDeletionAdapter['confirm']>().mockResolvedValue(pending),
      status: vi.fn<ServerDeletionAdapter['status']>().mockResolvedValue(pending),
    },
  };
  const terminal = vi.fn();
  const unavailable = vi.fn();
  return { adapter, store, terminal, unavailable, references };
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let view: Root;
beforeEach(() => setActiveSession(session));
afterEach(async () => {
  await act(async () => view?.unmount());
  clearActiveSession();
});
async function setup(h = services()) {
  view = createRoot({ textComponentTypes: ['Text'] });
  const tree = (selected: string | undefined, navigationKey = selected) => (
    <ServerDeletionProvider
      selectedServerId={selected}
      navigationKey={navigationKey}
      adapter={h.adapter}
      store={h.store}
      onTerminal={h.terminal}
      onUnavailable={h.unavailable}>
      <ServerDeletionAction serverId={id} />
      <ServerDeletionFeedback />
    </ServerDeletionProvider>
  );
  await act(async () => view.render(tree(id)));
  return {
    ...h,
    select: async (selected: string | undefined) =>
      act(async () => view.render(tree(selected))),
    navigate: async (key: string) => act(async () => view.render(tree(id, key))),
  };
}
function button(title: string) {
  return view.container
    .queryAll(node => node.type === 'Pressable')
    .find(
      node =>
        node.props.accessibilityLabel === title ||
        node
          .queryAll(child => child.type === 'Text')
          .some(child => child.children.join('') === title),
    );
}
async function press(title: string) {
  const node = button(title);
  if (!node) throw new Error(`Missing control: ${title}`);
  await act(async () => {
    if (!node.props.disabled) node.props.onPress();
  });
}
function text(value: string) {
  return view.container.queryAll(
    node => node.type === 'Text' && node.children.join('') === value,
  );
}
async function type(value: string) {
  await act(async () =>
    view.container
      .queryAll(node => node.type === 'TextInput')[0]
      .props.onChangeText(value),
  );
}
function modal() {
  return view.container.queryAll(node => node.type === 'Modal');
}
async function consent() {
  await press('Eliminar servidor');
  await type('Study group');
}
it.each(['', 'Different', 'study group'])(
  'rejects %s and cancels without mutation',
  async value => {
    const h = await setup();
    await press('Eliminar servidor');
    await type(value);
    await press('Confirmar eliminación');
    expect(h.adapter.deletion.confirm).not.toHaveBeenCalled();
    expect(text('Ingresá el nombre actual del servidor para confirmar.')).toHaveLength(1);
    await press('Cancelar');
    expect(modal()).toHaveLength(0);
    expect(h.references.size).toBe(0);
  },
);
it.each(['member', 'administrator'])('does not grant deletion to a %s', async () => {
  const h = services();
  h.adapter.membership.current.mockResolvedValue({
    serverId: id,
    membershipId: otherId,
    isOwner: false,
  });
  await setup(h);
  await press('Eliminar servidor');
  expect(button('Confirmar eliminación')).toBeUndefined();
  expect(text('Solo el propietario actual puede eliminar el servidor.')).toHaveLength(1);
  expect(h.adapter.deletion.confirm).not.toHaveBeenCalled();
});
it('consumes Android Back as cancellation before sending', async () => {
  const h = await setup();
  await press('Eliminar servidor');
  await act(async () => modal()[0].props.onRequestClose());
  expect(modal()).toHaveLength(0);
  expect(h.adapter.deletion.confirm).not.toHaveBeenCalled();
});
it('locks Back during submission, admits one command and shows pending then completed', async () => {
  const response = deferred<ServerDeletionOperation>();
  const h = services();
  h.adapter.deletion.confirm.mockReturnValue(response.promise);
  await setup(h);
  await consent();
  await press('Confirmar eliminación');
  expect(h.adapter.deletion.confirm).toHaveBeenCalledTimes(1);
  expect(button('Cancelar')!.props.disabled).toBe(true);
  await act(async () => modal()[0].props.onRequestClose());
  expect(modal()).toHaveLength(1);
  await act(async () => response.resolve(pending));
  expect(modal()).toHaveLength(0);
  expect(text('Servidor eliminado; limpieza pendiente.')).toHaveLength(1);
  expect(h.terminal).toHaveBeenCalledExactlyOnceWith(pending);
  expect(h.adapter.deletion.status).not.toHaveBeenCalled();
  h.adapter.deletion.status.mockResolvedValue(completed);
  await press('Comprobar eliminación');
  expect(text('Servidor eliminado. Limpieza completada.')).toHaveLength(1);
  expect(h.terminal).toHaveBeenCalledTimes(1);
  expect(h.references.has(id)).toBe(false);
  expect(getActiveSession()?.identity).toEqual(session.identity);
});
it('blocks submission on SecureStore failure', async () => {
  const h = services();
  h.store.remember.mockRejectedValue(new Error('storage'));
  await setup(h);
  await consent();
  await press('Confirmar eliminación');
  expect(h.adapter.deletion.confirm).not.toHaveBeenCalled();
  expect(
    text(
      'No pudimos guardar la referencia de recuperación. No se solicitó la eliminación.',
    ),
  ).toHaveLength(1);
  expect(view.container.queryAll(node => node.type === 'TextInput')[0].props.value).toBe(
    'Study group',
  );
});
it('recovers uncertainty through explicit reads and treats a failed read as inconclusive', async () => {
  const h = services();
  h.adapter.deletion.confirm.mockRejectedValue(new Error('lost'));
  await setup(h);
  await consent();
  await press('Confirmar eliminación');
  expect(
    text(
      'No pudimos confirmar la eliminación. Comprobá su estado antes de volver a intentarlo.',
    ),
  ).toHaveLength(1);
  h.adapter.deletion.status.mockRejectedValueOnce(
    new ServerDeletionError('recovery_unavailable'),
  );
  await press('Comprobar eliminación');
  expect(h.terminal).not.toHaveBeenCalled();
  h.adapter.deletion.status.mockResolvedValue(completed);
  await press('Comprobar eliminación');
  expect(text('Servidor eliminado. Limpieza completada.')).toHaveLength(1);
  expect(h.adapter.deletion.confirm).toHaveBeenCalledTimes(1);
});
it('keeps manual recovery outside a canceled uncertain sheet without restart', async () => {
  const h = services();
  h.adapter.deletion.confirm.mockRejectedValue(new Error('lost'));
  await setup(h);
  await consent();
  await press('Confirmar eliminación');
  await press('Cancelar');
  expect(button('Confirmar eliminación')).toBeUndefined();
  expect(button('Comprobar eliminación')).toBeDefined();
  expect(h.adapter.deletion.status).not.toHaveBeenCalled();
  h.adapter.deletion.status.mockResolvedValue(pending);
  await press('Comprobar eliminación');
  expect(text('Servidor eliminado; limpieza pendiente.')).toHaveLength(1);
  expect(h.adapter.deletion.confirm).toHaveBeenCalledTimes(1);
});
it('restores references without GET and hides another account references', async () => {
  const h = await setup(services([id]));
  expect(button('Comprobar eliminación')).toBeDefined();
  expect(h.adapter.deletion.status).not.toHaveBeenCalled();
  await act(async () =>
    setActiveSession({
      ...session,
      identity: { ...session.identity, userId: otherId, sessionId: otherId },
    }),
  );
  expect(button('Comprobar eliminación')).toBeUndefined();
  expect(h.adapter.deletion.confirm).not.toHaveBeenCalled();
});
it.each(['server', 'channel'] as const)(
  'retires a sent callback on %s navigation while preserving manual recovery',
  async destination => {
    const response = deferred<ServerDeletionOperation>();
    const h = services();
    h.adapter.deletion.confirm.mockReturnValue(response.promise);
    const screen = await setup(h);
    await consent();
    await press('Confirmar eliminación');
    if (destination === 'server') await screen.select(otherId);
    else await screen.navigate(`${id}/channel`);
    await act(async () => response.resolve(pending));
    expect(h.terminal).not.toHaveBeenCalled();
    expect(h.references.has(id)).toBe(true);
    await press('Comprobar eliminación');
    expect(h.terminal).toHaveBeenCalledExactlyOnceWith(pending);
  },
);
it('retires unfinished consent when navigating within the same server', async () => {
  const h = await setup();
  await consent();
  await h.navigate(`${id}/channel`);
  expect(modal()).toHaveLength(0);
  expect(h.adapter.deletion.confirm).not.toHaveBeenCalled();
  expect(h.references.size).toBe(0);
});
it('preserves known pending after conflicting completion data', async () => {
  const h = await setup();
  await consent();
  await press('Confirmar eliminación');
  h.adapter.deletion.status.mockResolvedValue({ ...completed, deletionEventId: otherId });
  await press('Comprobar eliminación');
  expect(text('Servidor eliminado; limpieza pendiente.')).toHaveLength(1);
  expect(
    text('No pudimos comprobar la eliminación. Intentá comprobarla nuevamente.'),
  ).toHaveLength(1);
});

it('withdraws inaccessible content without claiming a successful deletion', async () => {
  const h = services();
  h.adapter.deletion.confirm.mockRejectedValue(
    new ServerDeletionError('server_unavailable'),
  );
  await setup(h);
  await consent();
  await press('Confirmar eliminación');
  expect(h.unavailable).toHaveBeenCalledExactlyOnceWith(id);
  expect(h.terminal).not.toHaveBeenCalled();
});
it('retires confirmation when route focus or foreground ownership is lost', async () => {
  const h = await setup();
  await consent();
  await h.select(undefined);
  expect(modal()).toHaveLength(0);
  expect(h.adapter.deletion.confirm).not.toHaveBeenCalled();
  expect(h.references.size).toBe(0);
});
it('contains a synchronous recovery-store failure and retains login', async () => {
  const h = services();
  h.store.read.mockImplementationOnce(() => {
    throw new Error('storage');
  });
  await setup(h);
  expect(text('No pudimos cargar las referencias de eliminación.')).toHaveLength(1);
  expect(getActiveSession()?.identity).toEqual(session.identity);
  expect(h.adapter.deletion.status).not.toHaveBeenCalled();
});
