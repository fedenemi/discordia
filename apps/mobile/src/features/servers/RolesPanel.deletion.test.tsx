import { act } from 'react';
import { expect, it } from 'vitest';
import { RoleError } from '@discordia/shared';
import {
  deferred,
  role,
  serverId,
} from '../../../../../packages/shared/src/roles/testFixtures';
import {
  click,
  control,
  controls,
  disabled,
  input,
  open,
  roleService,
  text,
  type,
} from '../../../tests/roleWorkspace';

const choose = async (root: Parameters<typeof click>[0]) =>
  click(root, `Eliminar rol ${role.name}`);
const confirm = async (root: Parameters<typeof click>[0], name = role.name) => {
  await type(root, name, 'Nombre del rol a eliminar');
  await click(root, 'Confirmar eliminación');
};
it('opens an inline exact-name confirmation and cancels without a mutation', async () => {
  const { root, api } = await open();
  await choose(root);
  expect(root.queryAll(node => node.type === 'Modal')).toHaveLength(0);
  await type(root, role.name, 'Nombre del rol a eliminar');
  await click(root, 'Cancelar eliminación');
  expect(root.queryAll(node => node.type === 'TextInput')).toHaveLength(0);
  expect(api.delete).not.toHaveBeenCalled();
});
it.each(['', 'Other', role.name.toLowerCase(), ` ${role.name}`])(
  'does not delete with nonmatching name %s',
  async value => {
    const { root, api } = await open();
    await choose(root);
    await confirm(root, value);
    expect(api.delete).not.toHaveBeenCalled();
  },
);
it('uses captured identity, version and exact name and hides an acknowledged deletion', async () => {
  const { root, api } = await open();
  await choose(root);
  await confirm(root);
  expect(api.delete).toHaveBeenCalledWith(
    serverId,
    { roleId: role.id, version: role.version },
    expect.any(AbortSignal),
  );
  expect(controls(root, `Eliminar rol ${role.name}`)).toHaveLength(0);
});
it('has no delete action for the default role', async () => {
  const api = roleService();
  api.list.mockResolvedValue({ roles: [{ ...role, isDefault: true }], nextCursor: null });
  const { root } = await open(api);
  expect(controls(root, /^Eliminar rol/)).toHaveLength(0);
});
it('fences cancellation and duplicate requests while deletion is pending', async () => {
  const pending = deferred<void>();
  const api = roleService();
  api.delete.mockReturnValueOnce(pending.promise);
  const { root } = await open(api);
  await choose(root);
  await confirm(root);
  expect(disabled(control(root, 'Cancelar eliminación'))).toBe(true);
  expect(input(root, 'Nombre del rol a eliminar').props.editable).toBe(false);
  await click(root, 'Confirmar eliminación');
  expect(api.delete).toHaveBeenCalledTimes(1);
  await act(async () => pending.resolve());
});
it.each([
  'forbidden',
  'version_conflict',
  'deletion_uncertain',
  'session_expired',
] as const)('retains safe deletion recovery for %s without replay', async code => {
  const api = roleService();
  api.delete.mockRejectedValueOnce(new RoleError(code));
  const { root } = await open(api);
  await choose(root);
  await confirm(root);
  expect(text(root)).toContain(new RoleError(code).message);
  expect(api.delete).toHaveBeenCalledTimes(1);
  if (code === 'deletion_uncertain')
    expect(disabled(control(root, 'Confirmar eliminación'))).toBe(true);
});
it('requires a new selection after replacing the server scope', async () => {
  const { root, render, api } = await open();
  await choose(root);
  await type(root, role.name, 'Nombre del rol a eliminar');
  await render({ serverId: '99999999-9999-4999-8999-999999999999' });
  expect(controls(root, 'Confirmar eliminación')).toHaveLength(0);
  expect(api.delete).not.toHaveBeenCalled();
});
