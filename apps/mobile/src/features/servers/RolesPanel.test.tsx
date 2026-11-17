import { act } from 'react';
import { expect, it } from 'vitest';
import { RoleError } from '@discordia/shared';
import {
  deferred,
  role,
  secondRole,
  serverId,
} from '../../../../../packages/shared/src/roles/testFixtures';
import {
  click,
  controls,
  createName,
  input,
  open,
  roleService,
  text,
  type,
} from '../../../tests/roleWorkspace';

it('renders the inline catalog with default badges and no obsolete position or refresh controls', async () => {
  const api = roleService();
  api.list.mockResolvedValue({
    roles: [{ ...role, isDefault: true }, secondRole],
    nextCursor: null,
  });
  const { root } = await open(api);
  expect(root.queryAll(node => node.type === 'Modal')).toHaveLength(0);
  expect(text(root)).toContain('Rol por defecto');
  expect(text(root)).not.toMatch(/Posición|Consultar roles guardados|Crear un rol/);
  expect(controls(root, 'Crear rol')).toHaveLength(1);
});
it('creates from the name keyboard action without a separate submit button', async () => {
  const { root, api } = await open();
  await createName(root, 'New role');
  expect(api.create).toHaveBeenCalledWith(
    serverId,
    { name: 'New role' },
    expect.any(AbortSignal),
  );
  expect(controls(root, 'Crear rol')).toHaveLength(1);
  expect(api.list).toHaveBeenCalledTimes(2);
});
it.each(['', '   ', 'x'.repeat(101), 'a\0b'])(
  'rejects invalid creation input %s without a request',
  async value => {
    const { root, api } = await open();
    await createName(root, value);
    expect(api.create).not.toHaveBeenCalled();
    expect(
      root.queryAll(node => node.props.accessibilityRole === 'alert').length,
    ).toBeGreaterThan(0);
  },
);
it('dismisses a draft on blur and restores the dashed add entry', async () => {
  const { root, api } = await open();
  await click(root, 'Crear rol');
  await type(root, 'Draft');
  await act(async () => input(root).props.onBlur());
  expect(controls(root, 'Crear rol')).toHaveLength(1);
  expect(api.create).not.toHaveBeenCalled();
});
it('serializes duplicate keyboard submissions and protects the pending draft', async () => {
  const pending = deferred<typeof role>();
  const api = roleService();
  api.create.mockReturnValueOnce(pending.promise);
  const { root } = await open(api);
  await createName(root, 'Pending');
  await act(async () => {
    input(root).props.onSubmitEditing();
    input(root).props.onBlur();
  });
  expect(api.create).toHaveBeenCalledTimes(1);
  expect(input(root).props.editable).toBe(false);
  await act(async () => pending.resolve(role));
});
it.each(['forbidden', 'creation_uncertain'] as const)(
  'retains failed creation and recovery for %s',
  async code => {
    const api = roleService();
    api.create.mockRejectedValueOnce(new RoleError(code));
    const { root } = await open(api);
    await createName(root, 'Retained');
    expect(text(root)).toContain(new RoleError(code).message);
    expect(input(root).props.value).toBe('Retained');
    expect(api.create).toHaveBeenCalledTimes(1);
  },
);
it('loads exactly one next catalog page and keeps equal names as separate roles', async () => {
  const api = roleService();
  api.list
    .mockResolvedValueOnce({ roles: [role], nextCursor: 'next' })
    .mockResolvedValueOnce({ roles: [secondRole], nextCursor: null });
  const { root } = await open(api);
  await click(root, 'Cargar más roles');
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(controls(root, role.name)).toHaveLength(2);
});
it('offers explicit catalog read recovery without a mutation', async () => {
  const api = roleService();
  api.list.mockRejectedValueOnce(new RoleError('network_error'));
  const { root } = await open(api);
  expect(text(root)).toContain(new RoleError('network_error').message);
  await click(root, 'Revisar roles');
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(api.create).not.toHaveBeenCalled();
});
