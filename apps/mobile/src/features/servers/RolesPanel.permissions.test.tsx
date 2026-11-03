import { act } from 'react';
import { expect, it } from 'vitest';
import { RoleError } from '@discordia/shared';
import {
  deferred,
  role,
  serverId,
} from '../../../../../packages/shared/src/roles/testFixtures';
import {
  permissionLabels,
  type EditableRolePermission as RolePermission,
} from '../../../../../scripts/rolePermissionEditor.contract';
import {
  click,
  control,
  controls,
  disabled,
  expand,
  open,
  roleService,
  text,
} from '../../../tests/roleWorkspace';

it.each(Object.keys(permissionLabels) as RolePermission[])(
  'binds the explicit %s permission to a labelled checkbox',
  async permission => {
    const { root } = await open();
    await expand(root);
    const node = control(root, permissionLabels[permission]);
    expect(node.props.accessibilityRole).toBe('checkbox');
    expect(node.props.accessibilityState.checked).toBe(
      role.permissions.includes(permission),
    );
  },
);
it.each([false, true])(
  'disables an unchanged save including default=%s',
  async isDefault => {
    const api = roleService();
    api.list.mockResolvedValue({ roles: [{ ...role, isDefault }], nextCursor: null });
    const { root } = await open(api);
    await expand(root);
    expect(disabled(control(root, 'Guardar permisos'))).toBe(true);
    await click(root, 'Guardar permisos');
    expect(api.replacePermissions).not.toHaveBeenCalled();
    expect(controls(root, 'Usar permisos guardados')).toHaveLength(0);
  },
);
it('saves the complete grant set with its version and announces a bottom toast', async () => {
  const { root, api } = await open();
  await expand(root);
  await click(root, permissionLabels.send_messages);
  await click(root, 'Guardar permisos');
  expect(api.replacePermissions).toHaveBeenCalledWith(
    serverId,
    role.id,
    {
      permissions: role.permissions.filter(p => p !== 'send_messages'),
      version: role.version,
    },
    expect.any(AbortSignal),
  );
  expect(text(root)).toContain('Permisos guardados correctamente');
  expect(disabled(control(root, 'Guardar permisos'))).toBe(true);
});
it('discards a changed grant while keeping the role expanded', async () => {
  const { root, api } = await open();
  await expand(root);
  await click(root, permissionLabels.send_messages);
  await click(root, 'Descartar cambios');
  expect(control(root, role.name).props.accessibilityState.expanded).toBe(true);
  expect(
    control(root, permissionLabels.send_messages).props.accessibilityState.checked,
  ).toBe(true);
  expect(disabled(control(root, 'Guardar permisos'))).toBe(true);
  expect(api.replacePermissions).not.toHaveBeenCalled();
});
it('blocks duplicate permission writes and deletion during a pending save', async () => {
  const pending = deferred<typeof role>();
  const api = roleService();
  api.replacePermissions.mockReturnValueOnce(pending.promise);
  const { root } = await open(api);
  await expand(root);
  await click(root, permissionLabels.send_messages);
  await click(root, 'Guardar permisos');
  expect(disabled(control(root, `Eliminar rol ${role.name}`))).toBe(true);
  await click(root, /^(Guardar permisos|Guardando)/);
  expect(api.replacePermissions).toHaveBeenCalledTimes(1);
  await act(async () => pending.resolve({ ...role, permissions: [], version: 2 }));
});
it.each(['forbidden', 'version_conflict', 'update_uncertain'] as const)(
  'shows a safe permission failure %s without retrying automatically',
  async code => {
    const api = roleService();
    api.replacePermissions.mockRejectedValueOnce(new RoleError(code));
    const { root } = await open(api);
    await expand(root);
    await click(root, permissionLabels.send_messages);
    await click(root, 'Guardar permisos');
    expect(text(root)).toContain(new RoleError(code).message);
    expect(api.replacePermissions).toHaveBeenCalledTimes(1);
  },
);
it('retires permission drafts when the server scope changes', async () => {
  const { root, render } = await open();
  await expand(root);
  await click(root, permissionLabels.send_messages);
  await render({ serverId: '99999999-9999-4999-8999-999999999999' });
  expect(controls(root, 'Guardar permisos')).toHaveLength(0);
});

it('saves the reaction grant together with existing permissions', async () => {
  const { root, api } = await open();
  await expand(root);
  await click(root, permissionLabels.add_reactions);
  await click(root, 'Guardar permisos');
  expect(api.replacePermissions).toHaveBeenCalledWith(
    serverId,
    role.id,
    { permissions: [...role.permissions, 'add_reactions'].sort(), version: role.version },
    expect.any(AbortSignal),
  );
});
