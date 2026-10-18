import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { RoleError } from '@discordia/shared';
import {
  deferred,
  member,
  secondMember,
  role,
  serverId,
} from '../../../../../packages/shared/src/roles/testFixtures';
import {
  click,
  controls,
  expand,
  open,
  roleService,
  text,
} from '../../../tests/roleWorkspace';

it('loads members only after expanding a role and shows compact names without account IDs', async () => {
  const api = roleService();
  api.listMembers.mockResolvedValue({ members: [member], nextCursor: null });
  const names = vi.fn(async () => new Map([[member.userId, 'Alex']]));
  const { root } = await open(api, { namesReader: names });
  expect(api.listMembers).not.toHaveBeenCalled();
  await expand(root);
  expect(api.listMembers.mock.calls[0].slice(0, 2)).toEqual([serverId, role.id]);
  expect(text(root)).toContain('Alex');
  expect(text(root)).not.toContain(member.userId);
  expect(text(root)).not.toContain('ID de cuenta');
});
it('keeps equal names as separate membership rows', async () => {
  const api = roleService();
  api.listMembers.mockResolvedValue({
    members: [member, secondMember],
    nextCursor: null,
  });
  const { root } = await open(api, {
    namesReader: async () => new Map([[member.userId, 'Alex']]),
  });
  await expand(root);
  expect(
    root.queryAll(node => node.type === 'Text' && text(node) === 'Alex'),
  ).toHaveLength(2);
});
it('shows the empty role state without inventing membership', async () => {
  const { root } = await open();
  await expand(root);
  expect(text(root)).toContain('Este rol no tiene miembros asignados');
});
it('retains an unresolved member with a safe name fallback', async () => {
  const api = roleService();
  api.listMembers.mockResolvedValue({ members: [member], nextCursor: null });
  const { root } = await open(api, { namesReader: async () => new Map() });
  await expand(root);
  expect(text(root)).toContain('Nombre no disponible');
  expect(text(root)).not.toContain(member.userId);
});
it('paginates role members explicitly without draining pages', async () => {
  const api = roleService();
  api.listMembers
    .mockResolvedValueOnce({ members: [member], nextCursor: 'next' })
    .mockResolvedValueOnce({ members: [secondMember], nextCursor: null });
  const { root } = await open(api);
  await expand(root);
  expect(api.listMembers).toHaveBeenCalledTimes(1);
  await click(root, 'Cargar más miembros');
  expect(api.listMembers).toHaveBeenCalledTimes(2);
});
it.each(['forbidden', 'session_expired', 'network_error'] as const)(
  'shows a safe member-read failure %s',
  async code => {
    const api = roleService();
    api.listMembers.mockRejectedValueOnce(new RoleError(code));
    const { root } = await open(api);
    await expand(root);
    expect(text(root)).toContain(new RoleError(code).message);
  },
);
it('retires an old member read when the role workspace is replaced', async () => {
  const pending = deferred<{ members: (typeof member)[]; nextCursor: null }>();
  const api = roleService();
  api.listMembers.mockReturnValueOnce(pending.promise);
  const { root, render } = await open(api);
  await expand(root);
  const signal = api.listMembers.mock.calls[0][3];
  await render({ serverId: '99999999-9999-4999-8999-999999999999' });
  expect(signal.aborted).toBe(true);
  await act(async () => pending.resolve({ members: [member], nextCursor: null }));
  expect(controls(root, 'Guardar permisos')).toHaveLength(0);
});
