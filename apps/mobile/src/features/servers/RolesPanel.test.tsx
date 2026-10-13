import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  RoleError,
  setActiveSession,
  type RolePage,
  type RoleMembersAdapter,
  type RolesAdapter,
  type ServerRole,
} from '@discordia/shared';
import {
  deferred,
  otherServerId,
  role,
  secondRole,
  serverId,
  session,
} from '../../../../../packages/shared/src/roles/testFixtures';
import { RolesPanel } from './RolesPanel';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const production = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  selectDefault: vi.fn(),
  replacePermissions: vi.fn(),
  listMembers: vi.fn(),
}));
const roleMemberNamesReader = vi.hoisted(() => vi.fn(async () => new Map()));
vi.mock('../../core/mobileRolesAdapter', () => ({
  mobileRolesAdapter: production,
  mobileRoleMemberNamesReader: roleMemberNamesReader,
}));
vi.mock('react-native', () => {
  function host(type: string) {
    return function Host({
      children,
      ...props
    }: PropsWithChildren<Record<string, unknown>>) {
      return createElement(type, props, children);
    };
  }
  return {
    ActivityIndicator: host('ActivityIndicator'),
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    // Match Android's unmount of hidden Modal children.
    Modal: ({
      visible,
      children,
      ...props
    }: PropsWithChildren<Record<string, unknown>>) =>
      visible ? createElement('Modal', { visible, ...props }, children) : null,
    Pressable: host('Pressable'),
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    Platform: { OS: 'android' },
    StyleSheet: { create: (styles: unknown) => styles },
  };
});
function service() {
  return {
    list: vi
      .fn<RolesAdapter['list']>()
      .mockResolvedValue({ roles: [], nextCursor: null }),
    create: vi.fn<RolesAdapter['create']>().mockResolvedValue(role),
    selectDefault: vi.fn<RolesAdapter['selectDefault']>().mockResolvedValue(role),
    delete: vi.fn<RolesAdapter['delete']>().mockResolvedValue(undefined),
    replacePermissions: vi
      .fn<RolesAdapter['replacePermissions']>()
      .mockResolvedValue(role),
    listMembers: vi
      .fn<RoleMembersAdapter['listMembers']>()
      .mockResolvedValue({ members: [], nextCursor: null }),
  } satisfies RolesAdapter & RoleMembersAdapter;
}
function texts(root: TestInstance, value: string) {
  return root.queryAll(node => node.type === 'Text' && node.children.join('') === value);
}
function control(root: TestInstance, label: string) {
  const target = root
    .queryAll(node => node.type === 'Pressable')
    .find(
      node => node.props.accessibilityLabel === label || texts(node, label).length > 0,
    );
  if (!target) throw new Error(`Control not found: ${label}`);
  return target;
}
function input(root: TestInstance) {
  const target = root.queryAll(
    node =>
      node.type === 'TextInput' && node.props.accessibilityLabel === 'Nombre del rol',
  )[0];
  if (!target) throw new Error('Role name field not found');
  return target;
}
function catalog(root: TestInstance) {
  const target = root.queryAll(
    node => node.type === 'View' && node.props.accessibilityLabel === 'Catálogo de roles',
  )[0];
  if (!target) throw new Error('Role catalog not found');
  return target;
}
function press(root: TestInstance, label: string) {
  const target = control(root, label);
  if (target.props.disabled) throw new Error(`Control disabled: ${label}`);
  target.props.onPress();
}
async function settle(action: () => void) {
  await act(async () => {
    action();
    await Promise.resolve();
    await Promise.resolve();
  });
}
const views: Root[] = [];
async function open(api = service()) {
  const view = createRoot({ textComponentTypes: ['Text'] });
  views.push(view);
  await settle(() => view.render(<RolesPanel serverId={serverId} adapter={api} />));
  await settle(() => press(view.container, 'Roles'));
  expect(api.list).toHaveBeenCalledTimes(1);
  return { api, view };
}
async function name(view: Root, value: string) {
  await settle(() => input(view.container).props.onChangeText(value));
}
async function click(view: Root, label: string) {
  await settle(() => press(view.container, label));
}
beforeEach(() => setActiveSession(session));
afterEach(async () => {
  for (const view of views.splice(0)) await settle(() => view.unmount());
  clearActiveSession();
  vi.clearAllMocks();
});

describe('Mobile role catalog and creation with real Shared hooks', () => {
  it('opens named native controls, empty feedback, and keyboard-safe content, then returns to detail', async () => {
    const { api, view } = await open();
    expect(texts(view.container, 'Todavía no hay roles.')).toHaveLength(1);
    expect(input(view.container).props.maxLength).toBeUndefined();
    expect(
      view.container.queryAll(node => node.type === 'KeyboardAvoidingView').length,
    ).toBeGreaterThan(0);
    expect(
      view.container.queryAll(node => node.type === 'ScrollView').length,
    ).toBeGreaterThan(0);
    expect(input(view.container).props.allowFontScaling).not.toBe(false);
    expect(control(view.container, 'Crear rol').props.accessibilityRole).toBe('button');
    await click(view, 'Cerrar roles');
    expect(view.container.queryAll(node => node.type === 'TextInput')).toHaveLength(0);
    await click(view, 'Roles');
    expect(input(view.container)).toBeDefined();
    expect(api.list).toHaveBeenCalledTimes(1);
  });

  it.each([
    '',
    '   ',
    'a'.repeat(101),
    '😀'.repeat(101),
    'Bad\tname',
    'Bad\u00a0name',
    'Bad\u200bname',
  ])(
    'shows native field feedback and sends no POST for invalid input (%j)',
    async value => {
      const { api, view } = await open();
      await name(view, value);
      await click(view, 'Crear rol');
      const errors = view.container.queryAll(
        node =>
          node.type === 'Text' &&
          /Ingresá|100|control|separadores/.test(node.children.join('')),
      );
      expect(errors.length).toBeGreaterThan(0);
      expect(
        errors.some(
          node =>
            node.props.accessibilityRole === 'alert' ||
            node.props.accessibilityLiveRegion === 'polite' ||
            node.props.accessibilityLiveRegion === 'assertive',
        ),
      ).toBe(true);
      expect(api.create).not.toHaveBeenCalled();
    },
  );

  it.each(['  Study  TEAM  ', '😀'.repeat(100)])(
    'accepts normalized case, internal spaces, and astral code points (%s)',
    async value => {
      const { api, view } = await open();
      await name(view, value);
      await click(view, 'Crear rol');
      expect(api.create).toHaveBeenCalledExactlyOnceWith(
        serverId,
        { name: value.trim() },
        expect.any(AbortSignal),
      );
      expect(input(view.container).props.maxLength).toBeUndefined();
    },
  );

  it('locks rapid duplicate presses and close during pending creation, then announces success', async () => {
    const api = service();
    const pending = deferred<ServerRole>();
    api.create.mockReturnValueOnce(pending.promise);
    const { view } = await open(api);
    await name(view, role.name);
    const submit = control(view.container, 'Crear rol');
    await settle(() => {
      submit.props.onPress();
      submit.props.onPress();
    });
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(control(view.container, 'Creando rol…').props.disabled).toBe(true);
    expect(control(view.container, 'Cerrar roles').props.disabled).toBe(true);
    await settle(() => pending.resolve(role));
    expect(texts(catalog(view.container), role.name)).toHaveLength(1);
    expect(control(view.container, 'Crear otro rol').props.disabled).not.toBe(true);
    expect(
      view.container.queryAll(
        node =>
          node.type === 'Text' &&
          (node.props.accessibilityRole === 'alert' ||
            node.props.accessibilityLiveRegion === 'polite'),
      ).length,
    ).toBeGreaterThan(0);
  });

  it('allows members to submit and displays authoritative safe denial while preserving the draft', async () => {
    const api = service();
    api.create.mockRejectedValueOnce(new RoleError('forbidden'));
    const { view } = await open(api);
    await name(view, 'Member');
    await click(view, 'Crear rol');
    expect(texts(view.container, new RoleError('forbidden').message)).toHaveLength(1);
    expect(input(view.container).props.value).toBe('Member');
    expect(control(view.container, 'Crear rol').props.disabled).not.toBe(true);
    await click(view, 'Crear rol');
    expect(api.create).toHaveBeenCalledTimes(2);
  });

  it('requires checked acknowledgement after uncertainty and again after a later rejection, including close/reopen and refresh', async () => {
    const api = service();
    api.create
      .mockRejectedValueOnce(new RoleError('creation_uncertain'))
      .mockRejectedValueOnce(new RoleError('forbidden'));
    const { view } = await open(api);
    await name(view, 'Maybe committed');
    await click(view, 'Crear rol');
    expect(
      texts(view.container, new RoleError('creation_uncertain').message),
    ).toHaveLength(1);
    await click(view, 'Actualizar roles');
    await name(view, 'New draft');
    await click(view, 'Cerrar roles');
    await click(view, 'Roles');
    expect(input(view.container).props.value).toBe('New draft');
    expect(control(view.container, 'Crear rol').props.disabled).toBe(true);
    const label = 'Reconozco que puedo crear un rol duplicado';
    expect(control(view.container, label).props.accessibilityRole).toBe('checkbox');
    expect(control(view.container, label).props.accessibilityState).toMatchObject({
      checked: false,
    });
    await click(view, label);
    expect(control(view.container, label).props.accessibilityState).toMatchObject({
      checked: true,
    });
    await click(view, 'Crear rol');
    expect(texts(view.container, new RoleError('forbidden').message)).toHaveLength(1);
    expect(control(view.container, label).props.accessibilityState).toMatchObject({
      checked: false,
    });
    expect(control(view.container, 'Crear rol').props.disabled).toBe(true);
    expect(api.create).toHaveBeenCalledTimes(2);
    await click(view, label);
    await click(view, 'Crear rol');
    expect(api.create).toHaveBeenCalledTimes(3);
  });

  it('retains committed success and locks creation across failed refresh and close/reopen until reset', async () => {
    const api = service();
    api.list
      .mockResolvedValueOnce({ roles: [], nextCursor: null })
      .mockRejectedValue(new RoleError('network_error'));
    const { view } = await open(api);
    await name(view, role.name);
    await click(view, 'Crear rol');
    expect(texts(catalog(view.container), role.name)).toHaveLength(1);
    expect(texts(view.container, new RoleError('network_error').message)).toHaveLength(1);
    await click(view, 'Actualizar roles');
    await click(view, 'Cerrar roles');
    await click(view, 'Roles');
    expect(texts(view.container, 'Crear rol')).toHaveLength(0);
    expect(texts(catalog(view.container), role.name)).toHaveLength(1);
    expect(api.create).toHaveBeenCalledTimes(1);
    await click(view, 'Crear otro rol');
    expect(input(view.container).props.value).toBe('');
    expect(control(view.container, 'Crear rol').props.disabled).not.toBe(true);
  });

  it('shows equal names as separate roles after explicit Create another', async () => {
    const api = service();
    api.create.mockResolvedValueOnce(role).mockResolvedValueOnce(secondRole);
    api.list
      .mockResolvedValueOnce({ roles: [], nextCursor: null })
      .mockResolvedValueOnce({ roles: [role], nextCursor: null })
      .mockResolvedValueOnce({ roles: [role, secondRole], nextCursor: null });
    const { view } = await open(api);
    await name(view, role.name);
    await click(view, 'Crear rol');
    await click(view, 'Crear otro rol');
    await name(view, role.name);
    await click(view, 'Crear rol');
    expect(texts(catalog(view.container), role.name)).toHaveLength(2);
    expect(api.create).toHaveBeenCalledTimes(2);
  });

  it.each(['session_expired', 'unavailable'] as const)(
    'hides stale catalog after terminal create rejection (%s)',
    async code => {
      const api = service();
      api.list.mockResolvedValue({ roles: [role], nextCursor: null });
      api.create.mockRejectedValue(new RoleError(code));
      const { view } = await open(api);
      await name(view, 'New role');
      await click(view, 'Crear rol');
      expect(texts(view.container, new RoleError(code).message)).toHaveLength(1);
      expect(texts(view.container, role.name)).toHaveLength(0);
      expect(texts(view.container, 'Crear otro rol')).toHaveLength(0);
    },
  );

  it('includes a confirmed tail after fifty rows and deduplicates later paging without changing the cursor', async () => {
    const api = service();
    const first = Array.from({ length: 50 }, (_, i) => ({
      ...role,
      id: `10000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      name: `Role ${i}`,
      hierarchyPosition: i,
    }));
    const tail = { ...secondRole, name: 'Confirmed tail', hierarchyPosition: 80 };
    api.create.mockResolvedValue(tail);
    api.list
      .mockResolvedValueOnce({ roles: first, nextCursor: first[49].id })
      .mockResolvedValueOnce({ roles: first, nextCursor: first[49].id })
      .mockResolvedValueOnce({ roles: [tail], nextCursor: null });
    const { view } = await open(api);
    expect(texts(view.container, 'Catálogo parcial.')).toHaveLength(1);
    expect(api.list).toHaveBeenCalledTimes(1);
    await name(view, tail.name);
    await click(view, 'Crear rol');
    const labels = catalog(view.container)
      .queryAll(node => node.type === 'Text')
      .map(node => node.children.join(''))
      .filter(value => first.some(item => item.name === value) || value === tail.name);
    expect(labels).toEqual([...first.map(item => item.name), tail.name]);
    expect(api.list).toHaveBeenCalledTimes(2);
    await click(view, 'Cargar más roles');
    expect(api.list).toHaveBeenCalledTimes(3);
    expect(api.list).toHaveBeenLastCalledWith(
      serverId,
      first[49].id,
      expect.any(AbortSignal),
    );
    expect(texts(catalog(view.container), tail.name)).toHaveLength(1);
    expect(texts(view.container, 'Catálogo completo.')).toHaveLength(1);
    expect(texts(view.container, 'Cargar más roles')).toHaveLength(0);
  });

  it('exposes loading, blocks duplicate paging, keeps partial rows on transient error, and refreshes one first page', async () => {
    const api = service();
    const initial = deferred<RolePage>();
    const more = deferred<RolePage>();
    api.list
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(more.promise)
      .mockResolvedValue({ roles: [], nextCursor: null });
    const { view } = await open(api);
    expect(texts(view.container, 'Cargando roles…')).toHaveLength(1);
    await settle(() => initial.resolve({ roles: [role], nextCursor: role.id }));
    const load = control(view.container, 'Cargar más roles');
    await settle(() => {
      load.props.onPress();
      load.props.onPress();
    });
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(control(view.container, 'Cargando más roles…').props.disabled).toBe(true);
    await settle(() => more.reject(new RoleError('service_unavailable')));
    expect(texts(catalog(view.container), role.name)).toHaveLength(1);
    expect(
      texts(view.container, new RoleError('service_unavailable').message),
    ).toHaveLength(1);
    await click(view, 'Actualizar roles');
    expect(texts(view.container, 'Todavía no hay roles.')).toHaveLength(1);
    expect(api.list).toHaveBeenLastCalledWith(serverId, null, expect.any(AbortSignal));
  });

  it('keeps cached roles partial through invalid cursor and pending/failed refresh until successful recovery pages', async () => {
    const api = service();
    const failedRefresh = deferred<RolePage>();
    const recoveredRefresh = deferred<RolePage>();
    api.list
      .mockResolvedValueOnce({ roles: [role], nextCursor: role.id })
      .mockRejectedValueOnce(new RoleError('invalid_cursor'))
      .mockReturnValueOnce(failedRefresh.promise)
      .mockReturnValueOnce(recoveredRefresh.promise)
      .mockResolvedValueOnce({ roles: [], nextCursor: null });
    const { view } = await open(api);
    await click(view, 'Cargar más roles');
    expect(texts(view.container, new RoleError('invalid_cursor').message)).toHaveLength(
      1,
    );
    expect(texts(catalog(view.container), role.name)).toHaveLength(1);
    expect(texts(view.container, 'Cargar más roles')).toHaveLength(0);
    await click(view, 'Actualizar roles');
    expect(texts(view.container, 'Cargando roles…')).toHaveLength(1);
    expect(texts(catalog(view.container), role.name)).toHaveLength(1);
    expect(texts(view.container, 'Catálogo parcial.')).toHaveLength(1);
    expect(texts(view.container, 'Catálogo completo.')).toHaveLength(0);
    expect(texts(view.container, 'Cargar más roles')).toHaveLength(0);
    await settle(() =>
      setActiveSession({ ...session, accessToken: 'renewed-test-token' }),
    );
    expect(texts(view.container, 'Catálogo parcial.')).toHaveLength(1);
    expect(api.list).toHaveBeenCalledTimes(3);
    await settle(() => failedRefresh.reject(new RoleError('network_error')));
    expect(texts(view.container, new RoleError('network_error').message)).toHaveLength(1);
    expect(texts(catalog(view.container), role.name)).toHaveLength(1);
    expect(texts(view.container, 'Catálogo parcial.')).toHaveLength(1);
    expect(texts(view.container, 'Catálogo completo.')).toHaveLength(0);
    expect(texts(view.container, 'Cargar más roles')).toHaveLength(0);
    await click(view, 'Actualizar roles');
    await settle(() =>
      recoveredRefresh.resolve({ roles: [secondRole], nextCursor: secondRole.id }),
    );
    expect(api.list).toHaveBeenLastCalledWith(serverId, null, expect.any(AbortSignal));
    expect(control(view.container, 'Cargar más roles').props.disabled).not.toBe(true);
    expect(texts(view.container, 'Catálogo parcial.')).toHaveLength(1);
    await click(view, 'Cargar más roles');
    expect(texts(view.container, 'Catálogo completo.')).toHaveLength(1);
    expect(texts(view.container, 'Catálogo parcial.')).toHaveLength(0);
    expect(api.list).toHaveBeenLastCalledWith(
      serverId,
      secondRole.id,
      expect.any(AbortSignal),
    );
    expect(api.list).toHaveBeenCalledTimes(5);
  });

  it.each(['session_expired', 'forbidden', 'unavailable'] as const)(
    'hides retained catalog and acknowledged rows after terminal read (%s)',
    async code => {
      const api = service();
      api.list
        .mockResolvedValueOnce({ roles: [role], nextCursor: null })
        .mockResolvedValueOnce({ roles: [role], nextCursor: null })
        .mockRejectedValue(new RoleError(code));
      api.create.mockResolvedValue({ ...secondRole, name: 'Acknowledged role' });
      const { view } = await open(api);
      await name(view, 'Acknowledged role');
      await click(view, 'Crear rol');
      expect(texts(catalog(view.container), 'Acknowledged role')).toHaveLength(1);
      await click(view, 'Actualizar roles');
      expect(texts(view.container, new RoleError(code).message)).toHaveLength(1);
      expect(texts(view.container, 'Acknowledged role')).toHaveLength(0);
      expect(texts(view.container, role.name)).toHaveLength(0);
      expect(api.create).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['server', 'login'] as const)(
    'preserves cached completeness on renewal and clears it while %s replacement loads',
    async change => {
      const api = service();
      const replacement = deferred<RolePage>();
      api.list
        .mockResolvedValueOnce({ roles: [role], nextCursor: null })
        .mockReturnValueOnce(replacement.promise);
      const { view } = await open(api);
      await name(view, 'Retain draft');
      await settle(() =>
        setActiveSession({ ...session, accessToken: 'renewed-test-token' }),
      );
      expect(input(view.container).props.value).toBe('Retain draft');
      expect(texts(catalog(view.container), role.name)).toHaveLength(1);
      expect(texts(view.container, 'Catálogo completo.')).toHaveLength(1);
      expect(api.list).toHaveBeenCalledTimes(1);
      await settle(() => {
        if (change === 'server')
          view.render(<RolesPanel serverId={otherServerId} adapter={api} />);
        else
          setActiveSession({
            ...session,
            identity: {
              ...session.identity,
              sessionId: '66666666-6666-4666-8666-666666666666',
            },
          });
      });
      if (
        view.container
          .queryAll(node => node.type === 'Pressable')
          .some(
            node =>
              node.props.accessibilityLabel === 'Roles' ||
              texts(node, 'Roles').length > 0,
          )
      )
        await click(view, 'Roles');
      expect(input(view.container).props.value).toBe('');
      expect(texts(view.container, role.name)).toHaveLength(0);
      expect(texts(view.container, 'Catálogo completo.')).toHaveLength(0);
      expect(texts(view.container, 'Catálogo parcial.')).toHaveLength(0);
      await settle(() =>
        replacement.resolve({ roles: [secondRole], nextCursor: secondRole.id }),
      );
      expect(texts(view.container, 'Catálogo parcial.')).toHaveLength(1);
      expect(texts(view.container, 'Catálogo completo.')).toHaveLength(0);
    },
  );

  it.each(['server', 'login'] as const)(
    'ignores and aborts old read/create after %s replacement',
    async scope => {
      const api = service();
      const pendingRead = deferred<RolePage>();
      const pendingCreate = deferred<ServerRole>();
      api.list
        .mockReturnValueOnce(pendingRead.promise)
        .mockResolvedValue({ roles: [], nextCursor: null });
      api.create.mockReturnValueOnce(pendingCreate.promise);
      const { view } = await open(api);
      await name(view, 'Old draft');
      await click(view, 'Crear rol');
      const readSignal = api.list.mock.calls[0][2];
      const createSignal = api.create.mock.calls[0][2];
      await settle(() => {
        if (scope === 'server')
          view.render(<RolesPanel serverId={otherServerId} adapter={api} />);
        else
          setActiveSession({
            ...session,
            identity: {
              ...session.identity,
              userId: '77777777-7777-4777-8777-777777777777',
            },
          });
      });
      if (
        view.container
          .queryAll(node => node.type === 'Pressable')
          .some(
            node =>
              node.props.accessibilityLabel === 'Roles' ||
              texts(node, 'Roles').length > 0,
          )
      )
        await click(view, 'Roles');
      await settle(() => {
        pendingRead.resolve({ roles: [role], nextCursor: null });
        pendingCreate.resolve(role);
      });
      expect(readSignal.aborted).toBe(true);
      expect(createSignal.aborted).toBe(true);
      expect(input(view.container).props.value).toBe('');
      expect(texts(view.container, role.name)).toHaveLength(0);
      expect(texts(view.container, 'Crear otro rol')).toHaveLength(0);
      expect(api.list).toHaveBeenCalledTimes(2);
    },
  );

  it('uses the stable native production adapter when the adapter prop is omitted', async () => {
    production.list.mockResolvedValue({ roles: [], nextCursor: null });
    const view = createRoot({ textComponentTypes: ['Text'] });
    views.push(view);
    await settle(() => view.render(<RolesPanel serverId={serverId} />));
    await click(view, 'Roles');
    await name(view, 'Draft');
    expect(production.list).toHaveBeenCalledExactlyOnceWith(
      serverId,
      null,
      expect.any(AbortSignal),
    );
  });
});
