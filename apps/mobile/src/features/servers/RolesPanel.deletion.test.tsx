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
import { styles as serverStyles } from './styles';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// Native hosts expose props, while actual Shared hooks own all async behavior.
// These tests cannot establish OS keyboard layout or spoken TalkBack output.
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
    Modal: host('Modal'),
    Pressable: host('Pressable'),
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    Platform: { OS: 'android' },
    StyleSheet: { create: (styles: unknown) => styles },
  };
});
vi.mock('../../core/mobileRolesAdapter', () => ({
  mobileRolesAdapter: {},
  mobileRoleMemberNamesReader: vi.fn(async () => new Map()),
}));
const acknowledgement = 'Reconozco que la eliminación anterior pudo haberse completado';
const second = { ...secondRole, name: 'Second role' };

it('fences deletion during a dirty permission draft and PUT reconciliation, then targets the fresh version', async () => {
  const api = service();
  const pending = deferred<ServerRole>();
  const refresh = deferred<RolePage>();
  const updated = {
    ...role,
    version: role.version + 1,
    permissions: role.permissions.filter(permission => permission !== 'send_messages'),
  };
  api.replacePermissions.mockReturnValueOnce(pending.promise);
  const { view } = await open(api);
  await click(
    view,
    `Editar permisos de ${role.name}, posición ${role.hierarchyPosition}`,
  );
  await click(view, 'Enviar mensajes');
  const deletionAction = () =>
    control(view.container, `Eliminar rol ${role.name.replace(/\s+/g, ' ')}`);
  expect(deletionAction().props.disabled).toBe(true);
  api.list.mockReturnValueOnce(refresh.promise);
  await click(view, 'Guardar permisos');
  expect(api.replacePermissions).toHaveBeenCalledTimes(1);
  expect(api.delete).not.toHaveBeenCalled();
  await settle(() => pending.resolve(updated));
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(deletionAction().props.disabled).toBe(true);
  expect(api.delete).not.toHaveBeenCalled();
  await settle(() => refresh.resolve({ roles: [updated, second], nextCursor: null }));
  expect(deletionAction().props.disabled).toBe(false);
  await select(view);
  await typeConfirmation(view, updated.name);
  await click(view, 'Confirmar eliminación');
  expect(api.delete).toHaveBeenCalledTimes(1);
  expect(api.delete.mock.calls[0][1]).toEqual({
    roleId: updated.id,
    version: updated.version,
  });
  expect(
    view.container.queryAll(
      node => node.props.accessibilityLabel === `Permisos de ${updated.name}`,
    ),
  ).toHaveLength(0);
});

function service() {
  return {
    list: vi
      .fn<RolesAdapter['list']>()
      .mockResolvedValue({ roles: [role, second], nextCursor: null }),
    create: vi.fn<RolesAdapter['create']>().mockResolvedValue(role),
    selectDefault: vi.fn<RolesAdapter['selectDefault']>().mockResolvedValue(role),
    replacePermissions: vi
      .fn<RolesAdapter['replacePermissions']>()
      .mockResolvedValue(role),
    delete: vi.fn<RolesAdapter['delete']>().mockResolvedValue(undefined),
    listMembers: vi
      .fn<RoleMembersAdapter['listMembers']>()
      .mockResolvedValue({ members: [], nextCursor: null }),
  } satisfies RolesAdapter & RoleMembersAdapter;
}
function texts(root: TestInstance, value: string) {
  return root.queryAll(node => node.type === 'Text' && node.children.join('') === value);
}
function controls(root: TestInstance) {
  return root.queryAll(node => node.type === 'Pressable');
}
function control(root: TestInstance, label: string) {
  const result = controls(root).find(
    node => node.props.accessibilityLabel === label || texts(node, label).length > 0,
  );
  if (!result) throw new Error(`Control not found: ${label}`);
  return result;
}
function catalog(root: TestInstance) {
  const result = root.queryAll(
    node => node.type === 'View' && node.props.accessibilityLabel === 'Catálogo de roles',
  )[0];
  if (!result) throw new Error('Role catalog not found');
  return result;
}
function input(root: TestInstance, label = 'Nombre del rol a eliminar') {
  const result = root.queryAll(
    node => node.type === 'TextInput' && node.props.accessibilityLabel === label,
  )[0];
  if (!result) throw new Error(`Input not found: ${label}`);
  return result;
}
function modal(root: TestInstance) {
  const result = root.queryAll(node => node.type === 'Modal' && node.props.visible)[0];
  if (!result) throw new Error('Visible native Modal not found');
  return result;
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
async function click(view: Root, label: string) {
  await settle(() => press(view.container, label));
}
async function typeConfirmation(view: Root, value: string) {
  await settle(() => input(view.container).props.onChangeText(value));
}
async function select(view: Root, index = 0) {
  const actions = controls(catalog(view.container)).filter(node =>
    /^Eliminar rol /.test(node.props.accessibilityLabel || ''),
  );
  expect(actions.length).toBeGreaterThan(index);
  expect(actions[index].props.disabled).not.toBe(true);
  await settle(() => actions[index].props.onPress());
}
async function returnToCatalog(view: Root) {
  if (
    controls(view.container).some(
      node =>
        node.props.accessibilityLabel === 'Cancelar eliminación' ||
        texts(node, 'Cancelar eliminación').length,
    )
  )
    await click(view, 'Cancelar eliminación');
}
const views: Root[] = [];
async function open(api = service()) {
  const view = createRoot({ textComponentTypes: ['Text'] });
  views.push(view);
  await settle(() => view.render(<RolesPanel serverId={serverId} adapter={api} />));
  await click(view, 'Roles');
  expect(texts(catalog(view.container), role.name)).toHaveLength(1);
  return { api, view };
}
async function submit(
  view: Root,
  api: ReturnType<typeof service>,
  target = role,
  index = 0,
) {
  await select(view, index);
  await typeConfirmation(view, target.name);
  await click(view, 'Confirmar eliminación');
  expect(api.delete).toHaveBeenCalled();
}
function expectNoSuccess(view: Root) {
  expect(
    view.container.queryAll(
      node => node.type === 'Text' && /rol .*eliminado\./i.test(node.children.join('')),
    ),
  ).toHaveLength(0);
}
function replaceLogin() {
  setActiveSession({
    ...session,
    identity: { ...session.identity, sessionId: '66666666-6666-4666-8666-666666666666' },
  });
}
beforeEach(() => setActiveSession(session));
afterEach(async () => {
  for (const view of views.splice(0)) await settle(() => view.unmount());
  clearActiveSession();
});

describe('Android role deletion acceptance with real Shared hooks', () => {
  it.each(['button', 'Back'] as const)(
    'cancels with %s without DELETE and returns to the catalog',
    async method => {
      const { api, view } = await open();
      await select(view);
      await typeConfirmation(view, role.name);
      if (method === 'button') await click(view, 'Cancelar eliminación');
      else await settle(() => modal(view.container).props.onRequestClose());
      expect(texts(catalog(view.container), role.name)).toHaveLength(1);
      expect(api.delete).not.toHaveBeenCalled();
      expect(modal(view.container)).toBeDefined();
    },
  );

  it('presents a labelled keyboard-safe native confirmation with assignment/grant warning and accessible destructive action', async () => {
    const { view } = await open();
    await select(view);
    const dialog = modal(view.container);
    expect(texts(dialog, role.name)).toHaveLength(1);
    const warnings = dialog.queryAll(
      node => node.type === 'Text' && /asignaciones/i.test(node.children.join('')),
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].children.join('')).toMatch(/permisos/i);
    expect(
      dialog.queryAll(
        node => node.type === 'KeyboardAvoidingView' && node.props.behavior === 'height',
      ).length,
    ).toBeGreaterThan(0);
    expect(
      dialog.queryAll(
        node =>
          node.type === 'ScrollView' &&
          node.props.keyboardShouldPersistTaps === 'handled',
      ).length,
    ).toBeGreaterThan(0);
    const field = input(dialog);
    expect(field.props.autoCorrect).toBe(false);
    expect(field.props.autoCapitalize).toBe('none');
    expect(field.props.allowFontScaling).not.toBe(false);
    expect(field.props.maxLength).toBeUndefined();
    const confirm = control(dialog, 'Confirmar eliminación');
    expect(confirm.props.accessibilityRole).toBe('button');
    expect(confirm.props.style({ pressed: false })).toContainEqual(
      serverStyles.destructive,
    );
    expect(confirm.props.disabled).toBe(true);
    expect(confirm.props.accessibilityState).toMatchObject({ disabled: true });
    for (const text of dialog.queryAll(node => node.type === 'Text'))
      expect(text.props.allowFontScaling).not.toBe(false);
  });

  it.each([
    '',
    'study  TEAM',
    'Study TEAM',
    'Study   TEAM',
    ' Study  TEAM',
    'Study  TEAM ',
    'Study\tTEAM',
  ])('rejects non-exact confirmation %j without DELETE', async value => {
    const { api, view } = await open();
    await select(view);
    await typeConfirmation(view, value);
    expect(input(view.container).props.value).toBe(value);
    expect(control(view.container, 'Confirmar eliminación').props.disabled).toBe(true);
    // Direct callbacks bypass the native disabled host to check the submit guard.
    await settle(() => {
      control(view.container, 'Confirmar eliminación').props.onPress();
      input(view.container).props.onSubmitEditing?.();
    });
    expect(api.delete).not.toHaveBeenCalled();
  });

  it('accepts significant spaces and acknowledges only the captured role UUID and version', async () => {
    const { api, view } = await open();
    await submit(view, api);
    expect(api.delete).toHaveBeenCalledExactlyOnceWith(
      serverId,
      { roleId: role.id, version: role.version },
      expect.any(AbortSignal),
    );
    const success = texts(view.container, `Rol ${role.name} eliminado.`);
    expect(success).toHaveLength(1);
    expect(success[0].props.accessibilityLiveRegion).toBe('polite');
    expect(texts(catalog(view.container), role.name)).toHaveLength(0);
  });

  it('targets the second equal-named UUID and preserves the first for a later deletion', async () => {
    const api = service();
    api.list.mockResolvedValue({ roles: [role, secondRole], nextCursor: null });
    // open's single-name expectation is inappropriate for this fixture.
    const view = createRoot({ textComponentTypes: ['Text'] });
    views.push(view);
    await settle(() => view.render(<RolesPanel serverId={serverId} adapter={api} />));
    await click(view, 'Roles');
    expect(texts(catalog(view.container), role.name)).toHaveLength(2);
    await submit(view, api, secondRole, 1);
    expect(api.delete.mock.calls[0][1].roleId).toBe(secondRole.id);
    expect(texts(catalog(view.container), role.name)).toHaveLength(1);
    await submit(view, api);
    expect(api.delete.mock.calls[1][1].roleId).toBe(role.id);
  });

  it('clearly marks the current default and requires another default before it can be deleted', async () => {
    const api = service();
    api.list.mockResolvedValue({
      roles: [{ ...role, isDefault: true }, second],
      nextCursor: null,
    });
    const { view } = await open(api);
    expect(
      view.container.queryAll(
        node => node.type === 'Text' && /por defecto/i.test(node.children.join('')),
      ).length,
    ).toBeGreaterThan(0);
    expect(
      view.container.queryAll(
        node =>
          node.type === 'Text' &&
          /otro rol.*por defecto|por defecto.*otro rol/i.test(node.children.join('')),
      ).length,
    ).toBeGreaterThan(0);
    const actions = controls(catalog(view.container)).filter(node =>
      /^Eliminar rol /.test(node.props.accessibilityLabel || ''),
    );
    expect(actions.filter(node => !node.props.disabled)).toHaveLength(1);
    expect(
      actions.find(node => !node.props.disabled)!.props.accessibilityLabel,
    ).toContain(second.name);
    expect(api.delete).not.toHaveBeenCalled();
  });

  it('blocks duplicate presses, edits, Back, close, and competing actions until reconciliation finishes', async () => {
    const api = service();
    const deletion = deferred<void>();
    const refresh = deferred<RolePage>();
    api.delete.mockReturnValueOnce(deletion.promise);
    api.list
      .mockResolvedValueOnce({ roles: [role, second], nextCursor: second.id })
      .mockReturnValueOnce(refresh.promise);
    const { view } = await open(api);
    await select(view);
    await typeConfirmation(view, role.name);
    const confirm = control(view.container, 'Confirmar eliminación');
    await settle(() => {
      confirm.props.onPress();
      confirm.props.onPress();
    });
    expect(api.delete).toHaveBeenCalledTimes(1);
    expect(input(view.container).props.editable).toBe(false);
    expect(control(view.container, 'Cancelar eliminación').props.disabled).toBe(true);
    expect(control(view.container, 'Cerrar roles').props.disabled).toBe(true);
    await settle(() => modal(view.container).props.onRequestClose());
    expect(modal(view.container)).toBeDefined();
    await settle(() => deletion.resolve());
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(control(view.container, 'Cerrar roles').props.disabled).toBe(true);
    for (const action of controls(view.container).filter(node =>
      /Crear|Eliminar|Actualizar|Cargar más|Cancelar/.test(
        node.props.accessibilityLabel || '',
      ),
    ))
      expect(action.props.disabled).toBe(true);
    await settle(() => modal(view.container).props.onRequestClose());
    expect(modal(view.container)).toBeDefined();
    await settle(() => refresh.resolve({ roles: [second], nextCursor: null }));
    expect(control(view.container, 'Cerrar roles').props.disabled).not.toBe(true);
    expect(api.create).not.toHaveBeenCalled();
    expect(api.delete).toHaveBeenCalledTimes(1);
  });

  it('blocks deletion actions during a competing creation', async () => {
    const api = service();
    const pending = deferred<ServerRole>();
    api.create.mockReturnValueOnce(pending.promise);
    const { view } = await open(api);
    await settle(() =>
      input(view.container, 'Nombre del rol').props.onChangeText('New role'),
    );
    await click(view, 'Crear rol');
    const actions = controls(catalog(view.container)).filter(node =>
      /^Eliminar rol /.test(node.props.accessibilityLabel || ''),
    );
    expect(actions).toHaveLength(2);
    for (const action of actions) expect(action.props.disabled).toBe(true);
    expect(api.delete).not.toHaveBeenCalled();
    await settle(() => pending.resolve(second));
  });

  it('announces safe denial without removing the role and permits an intentional retry', async () => {
    const api = service();
    api.delete.mockRejectedValueOnce(new RoleError('forbidden'));
    const { view } = await open(api);
    await submit(view, api);
    const feedback = texts(view.container, new RoleError('forbidden').message);
    expect(feedback).toHaveLength(1);
    expect(feedback[0].props.accessibilityRole).toBe('alert');
    expect(feedback[0].props.accessibilityLiveRegion).toBe('assertive');
    expectNoSuccess(view);
    await returnToCatalog(view);
    expect(texts(catalog(view.container), role.name)).toHaveLength(1);
    expect(api.list).toHaveBeenCalledTimes(1);
    await submit(view, api);
    expect(api.delete).toHaveBeenCalledTimes(2);
  });

  it('never presents unavailable or catalog absence as deletion success', async () => {
    const api = service();
    api.delete.mockRejectedValueOnce(new RoleError('unavailable'));
    api.list
      .mockResolvedValueOnce({ roles: [role], nextCursor: null })
      .mockResolvedValue({ roles: [], nextCursor: null });
    const { view } = await open(api);
    await submit(view, api);
    expect(texts(view.container, new RoleError('unavailable').message)).toHaveLength(1);
    expect(api.list).toHaveBeenCalledTimes(2);
    expectNoSuccess(view);
    expect(api.delete).toHaveBeenCalledTimes(1);
  });

  it.each(['version_conflict', 'default_role'] as const)(
    'reads again after %s and requires a newly reviewed confirmation',
    async code => {
      const api = service();
      const refreshed = deferred<RolePage>();
      api.delete.mockRejectedValueOnce(new RoleError(code));
      api.list
        .mockResolvedValueOnce({ roles: [role], nextCursor: null })
        .mockReturnValueOnce(refreshed.promise);
      const { view } = await open(api);
      await submit(view, api);
      expect(texts(view.container, new RoleError(code).message)).toHaveLength(1);
      expect(api.list).toHaveBeenCalledTimes(2);
      const fresh = { ...role, version: 8, isDefault: code === 'default_role' };
      await settle(() => refreshed.resolve({ roles: [fresh], nextCursor: null }));
      expect(api.delete).toHaveBeenCalledTimes(1);
      expectNoSuccess(view);
      const staleConfirmation = controls(view.container).find(
        node =>
          node.props.accessibilityLabel === 'Confirmar eliminación' ||
          texts(node, 'Confirmar eliminación').length > 0,
      );
      if (staleConfirmation) expect(staleConfirmation.props.disabled).toBe(true);
      await returnToCatalog(view);
      if (code === 'default_role') {
        for (const action of controls(catalog(view.container)).filter(node =>
          /^Eliminar rol /.test(node.props.accessibilityLabel || ''),
        ))
          expect(action.props.disabled).toBe(true);
      } else {
        await select(view);
        expect(input(view.container).props.value).toBe('');
        expect(control(view.container, 'Confirmar eliminación').props.disabled).toBe(
          true,
        );
        await typeConfirmation(view, fresh.name);
        await click(view, 'Confirmar eliminación');
        expect(api.delete).toHaveBeenCalledTimes(2);
        expect(api.delete.mock.calls[1][1]).toEqual({ roleId: role.id, version: 8 });
      }
    },
  );

  it('keeps stale-version retry blocked through failed refresh until an explicit fresh read and review', async () => {
    const api = service();
    api.delete.mockRejectedValueOnce(new RoleError('version_conflict'));
    api.list
      .mockResolvedValueOnce({ roles: [role], nextCursor: null })
      .mockRejectedValueOnce(new RoleError('network_error'))
      .mockResolvedValue({ roles: [{ ...role, version: 9 }], nextCursor: null });
    const { view } = await open(api);
    await submit(view, api);
    expect(texts(view.container, new RoleError('network_error').message)).toHaveLength(1);
    await returnToCatalog(view);
    for (const action of controls(catalog(view.container)).filter(node =>
      /^Eliminar rol /.test(node.props.accessibilityLabel || ''),
    ))
      expect(action.props.disabled).toBe(true);
    await click(view, 'Actualizar roles');
    await select(view);
    expect(input(view.container).props.value).toBe('');
    await typeConfirmation(view, role.name);
    await click(view, 'Confirmar eliminación');
    expect(api.delete).toHaveBeenCalledTimes(2);
    expect(api.delete.mock.calls[1][1].version).toBe(9);
  });

  it('retains uncertainty through renewal, refresh, collapse and a later denial, requiring acknowledgement and a fresh name', async () => {
    const api = service();
    api.delete
      .mockRejectedValueOnce(new RoleError('deletion_uncertain'))
      .mockRejectedValueOnce(new RoleError('forbidden'));
    const { view } = await open(api);
    await submit(view, api);
    expect(
      texts(view.container, new RoleError('deletion_uncertain').message),
    ).toHaveLength(1);
    await returnToCatalog(view);
    await click(view, 'Actualizar roles');
    expect(api.list).toHaveBeenCalledTimes(3);
    await settle(() =>
      setActiveSession({ ...session, accessToken: 'renewed-test-token' }),
    );
    await click(view, 'Cerrar roles');
    await click(view, 'Roles');
    expect(
      texts(view.container, new RoleError('deletion_uncertain').message),
    ).toHaveLength(1);
    await select(view);
    expect(input(view.container).props.value).toBe('');
    await typeConfirmation(view, role.name);
    expect(control(view.container, 'Confirmar eliminación').props.disabled).toBe(true);
    const checkbox = control(view.container, acknowledgement);
    expect(checkbox.props.accessibilityRole).toBe('checkbox');
    expect(checkbox.props.accessibilityState).toMatchObject({ checked: false });
    await click(view, acknowledgement);
    expect(
      control(view.container, acknowledgement).props.accessibilityState,
    ).toMatchObject({ checked: true });
    await click(view, 'Confirmar eliminación');
    expect(texts(view.container, new RoleError('forbidden').message)).toHaveLength(1);
    expect(api.delete).toHaveBeenCalledTimes(2);
    expect(
      control(view.container, acknowledgement).props.accessibilityState,
    ).toMatchObject({ checked: false });
    expect(input(view.container).props.value).toBe('');
    expect(control(view.container, 'Confirmar eliminación').props.disabled).toBe(true);
  });

  it('keeps uncertainty when a complete catalog no longer contains the target UUID', async () => {
    const api = service();
    api.delete.mockRejectedValueOnce(new RoleError('deletion_uncertain'));
    api.list
      .mockResolvedValueOnce({ roles: [role], nextCursor: null })
      .mockResolvedValue({ roles: [], nextCursor: null });
    const { view } = await open(api);
    await submit(view, api);
    await returnToCatalog(view);
    await click(view, 'Cerrar roles');
    await click(view, 'Roles');
    expect(
      texts(view.container, new RoleError('deletion_uncertain').message),
    ).toHaveLength(1);
    expectNoSuccess(view);
    expect(api.delete).toHaveBeenCalledTimes(1);
  });

  it('filters successive acknowledged UUIDs through failed reads and stale later pages without changing the cursor', async () => {
    const api = service();
    api.list
      .mockResolvedValueOnce({ roles: [role, second], nextCursor: null })
      .mockRejectedValueOnce(new RoleError('network_error'))
      .mockRejectedValueOnce(new RoleError('network_error'))
      .mockResolvedValueOnce({ roles: [role], nextCursor: role.id })
      .mockResolvedValueOnce({ roles: [role, second], nextCursor: null });
    const { view } = await open(api);
    await submit(view, api);
    expect(texts(view.container, `Rol ${role.name} eliminado.`)).toHaveLength(1);
    expect(texts(view.container, new RoleError('network_error').message)).toHaveLength(1);
    await returnToCatalog(view);
    expect(texts(catalog(view.container), role.name)).toHaveLength(0);
    await submit(view, api, second);
    await returnToCatalog(view);
    expect(texts(catalog(view.container), role.name)).toHaveLength(0);
    expect(texts(catalog(view.container), second.name)).toHaveLength(0);
    await click(view, 'Actualizar roles');
    await click(view, 'Cargar más roles');
    expect(api.list).toHaveBeenLastCalledWith(serverId, role.id, expect.any(AbortSignal));
    await click(view, 'Cerrar roles');
    await click(view, 'Roles');
    expect(texts(catalog(view.container), role.name)).toHaveLength(0);
    expect(texts(catalog(view.container), second.name)).toHaveLength(0);
    expect(api.delete).toHaveBeenCalledTimes(2);
  });

  it('removes a stale acknowledged creation snapshot after deletion despite both refresh failures', async () => {
    const api = service();
    api.list
      .mockResolvedValueOnce({ roles: [role], nextCursor: null })
      .mockRejectedValue(new RoleError('network_error'));
    api.create.mockResolvedValue(second);
    const { view } = await open(api);
    await settle(() =>
      input(view.container, 'Nombre del rol').props.onChangeText(second.name),
    );
    await click(view, 'Crear rol');
    expect(texts(catalog(view.container), second.name)).toHaveLength(1);
    await submit(view, api, second, 1);
    expect(texts(view.container, `Rol ${second.name} eliminado.`)).toHaveLength(1);
    await returnToCatalog(view);
    await click(view, 'Cerrar roles');
    await click(view, 'Roles');
    expect(texts(catalog(view.container), second.name)).toHaveLength(0);
    expect(texts(view.container, `Rol ${second.name} creado.`)).toHaveLength(0);
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(api.delete).toHaveBeenCalledTimes(1);
  });

  it('retains typed confirmation during same-login access-token renewal', async () => {
    const { api, view } = await open();
    await select(view);
    await typeConfirmation(view, role.name);
    await settle(() =>
      setActiveSession({ ...session, accessToken: 'renewed-test-token' }),
    );
    expect(input(view.container).props.value).toBe(role.name);
    expect(api.list).toHaveBeenCalledTimes(1);
    await click(view, 'Confirmar eliminación');
    expect(api.delete).toHaveBeenCalledTimes(1);
  });

  it.each(['server', 'adapter', 'login'] as const)(
    'clears deletion filtering and selection on %s replacement',
    async scope => {
      const { api, view } = await open();
      await submit(view, api);
      const replacement = service();
      const nextServer = scope === 'server' ? otherServerId : serverId;
      const nextAdapter = scope === 'adapter' ? replacement : api;
      nextAdapter.list.mockResolvedValue({
        roles: [{ ...role, serverId: nextServer }],
        nextCursor: null,
      });
      await settle(() => {
        if (scope === 'login') replaceLogin();
        else view.render(<RolesPanel serverId={nextServer} adapter={nextAdapter} />);
      });
      await click(view, 'Roles');
      expect(texts(catalog(view.container), role.name)).toHaveLength(1);
      expectNoSuccess(view);
      await select(view);
      expect(input(view.container).props.value).toBe('');
      expect(
        controls(view.container).filter(
          node => node.props.accessibilityLabel === acknowledgement,
        ),
      ).toHaveLength(0);
    },
  );

  it.each(['server', 'adapter', 'login'] as const)(
    'aborts and ignores late DELETE acknowledgement after %s replacement',
    async scope => {
      const api = service();
      const pending = deferred<void>();
      api.delete.mockReturnValueOnce(pending.promise);
      const { view } = await open(api);
      await submit(view, api);
      const signal = api.delete.mock.calls[0][2];
      const replacement = service();
      const nextServer = scope === 'server' ? otherServerId : serverId;
      const nextAdapter = scope === 'adapter' ? replacement : api;
      nextAdapter.list.mockResolvedValue({
        roles: [{ ...role, serverId: nextServer }],
        nextCursor: null,
      });
      await settle(() => {
        if (scope === 'login') replaceLogin();
        else view.render(<RolesPanel serverId={nextServer} adapter={nextAdapter} />);
      });
      await click(view, 'Roles');
      const readCount = nextAdapter.list.mock.calls.length;
      await settle(() => pending.resolve());
      expect(signal.aborted).toBe(true);
      expectNoSuccess(view);
      expect(texts(catalog(view.container), role.name)).toHaveLength(1);
      expect(nextAdapter.list).toHaveBeenCalledTimes(readCount);
    },
  );

  it.each(['server', 'adapter', 'login'] as const)(
    'resets uncertainty and typed consent on %s replacement',
    async scope => {
      const api = service();
      api.delete.mockRejectedValueOnce(new RoleError('deletion_uncertain'));
      const { view } = await open(api);
      await submit(view, api);
      await returnToCatalog(view);
      await select(view);
      await typeConfirmation(view, role.name);
      await click(view, acknowledgement);
      const nextServer = scope === 'server' ? otherServerId : serverId;
      const nextAdapter = scope === 'adapter' ? service() : api;
      nextAdapter.list.mockResolvedValue({
        roles: [{ ...role, serverId: nextServer }],
        nextCursor: null,
      });
      await settle(() => {
        if (scope === 'login') replaceLogin();
        else view.render(<RolesPanel serverId={nextServer} adapter={nextAdapter} />);
      });
      await click(view, 'Roles');
      expect(
        texts(view.container, new RoleError('deletion_uncertain').message),
      ).toHaveLength(0);
      await select(view);
      expect(input(view.container).props.value).toBe('');
      expect(
        controls(view.container).filter(
          node => node.props.accessibilityLabel === acknowledgement,
        ),
      ).toHaveLength(0);
      expect(control(view.container, 'Confirmar eliminación').props.disabled).toBe(true);
    },
  );

  it.each(['server', 'adapter', 'login'] as const)(
    'retires a late reconciliation page on %s replacement',
    async scope => {
      const api = service();
      const refresh = deferred<RolePage>();
      api.list
        .mockResolvedValueOnce({ roles: [role], nextCursor: null })
        .mockReturnValueOnce(refresh.promise);
      const { view } = await open(api);
      await submit(view, api);
      expect(api.list).toHaveBeenCalledTimes(2);
      const signal = api.list.mock.calls[1][2];
      const nextServer = scope === 'server' ? otherServerId : serverId;
      const nextAdapter = scope === 'adapter' ? service() : api;
      const fresh = { ...second, serverId: nextServer };
      nextAdapter.list.mockResolvedValue({ roles: [fresh], nextCursor: null });
      await settle(() => {
        if (scope === 'login') replaceLogin();
        else view.render(<RolesPanel serverId={nextServer} adapter={nextAdapter} />);
      });
      await click(view, 'Roles');
      await settle(() => refresh.resolve({ roles: [role], nextCursor: null }));
      expect(signal.aborted).toBe(true);
      expectNoSuccess(view);
      expect(texts(catalog(view.container), role.name)).toHaveLength(0);
      expect(texts(catalog(view.container), fresh.name)).toHaveLength(1);
      expect(control(view.container, 'Cerrar roles').props.disabled).not.toBe(true);
    },
  );

  it('requires a fresh name after cancellation and keeps acknowledgement alone insufficient', async () => {
    const api = service();
    api.delete.mockRejectedValueOnce(new RoleError('deletion_uncertain'));
    const { view } = await open(api);
    await select(view);
    await typeConfirmation(view, role.name);
    await click(view, 'Cancelar eliminación');
    await select(view);
    expect(input(view.container).props.value).toBe('');
    await typeConfirmation(view, role.name);
    await click(view, 'Confirmar eliminación');
    await returnToCatalog(view);
    await select(view);
    expect(input(view.container).props.value).toBe('');
    await click(view, acknowledgement);
    expect(control(view.container, 'Confirmar eliminación').props.disabled).toBe(true);
    expect(api.delete).toHaveBeenCalledTimes(1);
  });

  it('retires pending deletion on unmount without reconciling a late response', async () => {
    const api = service();
    const pending = deferred<void>();
    api.delete.mockReturnValueOnce(pending.promise);
    const { view } = await open(api);
    await submit(view, api);
    const signal = api.delete.mock.calls[0][2];
    await settle(() => view.unmount());
    views.splice(views.indexOf(view), 1);
    await settle(() => pending.resolve());
    expect(signal.aborted).toBe(true);
    expect(api.list).toHaveBeenCalledTimes(1);
  });
});
describe('Android deletion recovery regressions', () => {
  it.each(['forbidden', 'deletion_uncertain'] as const)(
    'accepts fresh consent after %s and locks duplicate retries',
    async code => {
      const api = service();
      api.delete.mockRejectedValueOnce(new RoleError(code));
      const { view } = await open(api);
      await submit(view, api);
      expect(input(view.container).props.value).toBe('');
      await typeConfirmation(view, role.name);
      expect(input(view.container).props.value).toBe(role.name);
      if (code === 'deletion_uncertain') {
        expect(control(view.container, 'Confirmar eliminación').props.disabled).toBe(
          true,
        );
        await click(view, acknowledgement);
      }
      const pending = deferred<void>();
      api.delete.mockReturnValueOnce(pending.promise);
      const confirm = control(view.container, 'Confirmar eliminación');
      await settle(() => {
        confirm.props.onPress();
        confirm.props.onPress();
      });
      expect(api.delete).toHaveBeenCalledTimes(2);
      await settle(() => pending.resolve());
    },
  );

  it('keeps DELETE session expiry hidden through Back/reopen and recovers after scope replacement', async () => {
    const api = service();
    api.delete.mockRejectedValueOnce(new RoleError('session_expired'));
    const { view } = await open(api);
    await submit(view, api);
    expect(view.container.queryAll(node => node.type === 'TextInput')).toHaveLength(0);
    expect(() => catalog(view.container)).toThrow();
    await settle(() => modal(view.container).props.onRequestClose());
    await click(view, 'Roles');
    expect(() => catalog(view.container)).toThrow();
    await settle(() =>
      view.render(<RolesPanel serverId={otherServerId} adapter={api} />),
    );
    expect(texts(catalog(view.container), role.name)).toHaveLength(1);
    expect(api.delete).toHaveBeenCalledTimes(1);
  });

  it.each(['version_conflict', 'default_role'] as const)(
    'requires later-page observations after a created tail receives %s',
    async code => {
      const api = service();
      api.create.mockResolvedValueOnce(second);
      api.list.mockResolvedValue({ roles: [role], nextCursor: null });
      const { view } = await open(api);
      await settle(() =>
        input(view.container, 'Nombre del rol').props.onChangeText(second.name),
      );
      await click(view, 'Crear rol');
      api.delete.mockRejectedValueOnce(new RoleError(code));
      api.list.mockRejectedValueOnce(new RoleError('network_error'));
      await submit(view, api, second, 1);
      expect(texts(catalog(view.container), second.name)).toHaveLength(0);
      expectNoSuccess(view);
      expect(api.delete).toHaveBeenCalledTimes(1);
      api.list.mockResolvedValueOnce({ roles: [role], nextCursor: 'later' });
      await click(view, 'Actualizar roles');
      expect(texts(catalog(view.container), second.name)).toHaveLength(0);
      const fresh = { ...second, version: 8, isDefault: code === 'default_role' };
      api.list.mockResolvedValueOnce({ roles: [fresh], nextCursor: null });
      await click(view, 'Cargar más roles');
      expect(texts(catalog(view.container), second.name)).toHaveLength(1);
      expect(api.delete).toHaveBeenCalledTimes(1);
      expectNoSuccess(view);
      if (fresh.isDefault) {
        expect(() => control(view.container, `Eliminar rol ${second.name}`)).toThrow();
      } else {
        await submit(view, api, fresh, 1);
        expect(api.delete.mock.calls[1][1]).toEqual({ roleId: second.id, version: 8 });
      }
    },
  );
});
