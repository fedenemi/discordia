import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  RoleError,
  setActiveSession,
  type RoleMemberPage,
  type ProfileNamesReader,
} from '@discordia/shared';
import {
  deferred,
  member,
  otherServerId,
  role,
  serverId,
  session,
} from '../../../../../packages/shared/src/roles/testFixtures';
import {
  memberService,
  namesReader,
  thirdMember,
} from '../../../../../packages/shared/src/roles/namedRoleMembers.testFixtures';
import {
  clickRoleAction as click,
  expandRole,
  openRoleWorkspace as open,
  roleToggles,
} from '../../test/roleWorkspace';
import { RolesPanel } from './RolesPanel';

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});
const members = () =>
  screen.getByRole('region', {
    name: `Miembros de ${role.name}`.replace(/\s+/g, ' '),
  });
const names = () => within(members()).findAllByText('Alex');

it('reads only an explicitly expanded role and renders duplicate names as distinct avatar/name rows without account IDs', async () => {
  const api = memberService();
  const reader = namesReader();
  await open(api, reader);
  expect(api.listMembers).not.toHaveBeenCalled();
  expandRole();
  expect(await names()).toHaveLength(2);
  const rows = within(members()).getAllByRole('listitem');
  expect(rows).toHaveLength(2);
  expect(rows.every((row) => row.querySelector('.message-avatar'))).toBe(true);
  expect(screen.queryByText(new RegExp(member.userId))).toBeNull();
  expect(api.listMembers.mock.calls[0].slice(0, 3)).toEqual([
    serverId,
    role.id,
    null,
  ]);
  expect(
    screen.queryByRole('button', { name: 'Actualizar miembros' }),
  ).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'Reintentar nombres' }),
  ).toBeNull();
});

it('announces loading and shows empty only after an authoritative successful read', async () => {
  const api = memberService();
  const pending = deferred<RoleMemberPage>();
  api.listMembers.mockReturnValueOnce(pending.promise);
  await open(api, namesReader());
  expandRole();
  expect(within(members()).getByText('Cargando miembros…')).toBeInTheDocument();
  expect(screen.queryByText('Sin miembros asignados.')).toBeNull();
  await act(async () => pending.resolve({ members: [], nextCursor: null }));
  expect(
    within(members()).getByText('Sin miembros asignados.'),
  ).toBeInTheDocument();
});

it('distinguishes a failed initial read from an empty assignment list', async () => {
  const api = memberService();
  api.listMembers.mockRejectedValueOnce(new RoleError('network_error'));
  await open(api, namesReader());
  expandRole();
  expect(await within(members()).findByRole('alert')).toHaveTextContent(
    new RoleError('network_error').message,
  );
  expect(screen.queryByText('Sin miembros asignados.')).toBeNull();
});

it('pages only on demand and serializes continuation while retaining resolved names', async () => {
  const api = memberService();
  const pending = deferred<RoleMemberPage>();
  api.listMembers
    .mockResolvedValueOnce({ members: [member], nextCursor: 'opaque' })
    .mockReturnValueOnce(pending.promise);
  await open(api, namesReader());
  expandRole();
  expect(await names()).toHaveLength(1);
  act(() => {
    click('Cargar más miembros');
    click('Cargar más miembros');
  });
  expect(api.listMembers).toHaveBeenCalledTimes(2);
  expect(api.listMembers.mock.calls[1].slice(0, 3)).toEqual([
    serverId,
    role.id,
    'opaque',
  ]);
  await act(async () =>
    pending.resolve({ members: [thirdMember], nextCursor: null }),
  );
  expect(await names()).toHaveLength(2);
  expect(
    screen.queryByRole('button', { name: 'Cargar más miembros' }),
  ).toBeNull();
});

it.each(['network_error', 'service_unavailable', 'invalid_cursor'] as const)(
  'retains stale named rows after %s continuation without inventing completion',
  async (code) => {
    const api = memberService();
    api.listMembers
      .mockResolvedValueOnce({ members: [member], nextCursor: 'opaque' })
      .mockRejectedValueOnce(new RoleError(code));
    await open(api, namesReader());
    expandRole();
    await names();
    click('Cargar más miembros');
    await within(members()).findByRole('alert');
    expect(await names()).toHaveLength(1);
    expect(screen.queryByText('Sin miembros asignados.')).toBeNull();
    expect(api.listMembers).toHaveBeenCalledTimes(2);
  },
);

it.each(['forbidden', 'unavailable', 'session_expired'] as const)(
  'clears protected observations after terminal %s continuation',
  async (code) => {
    const api = memberService();
    api.listMembers
      .mockResolvedValueOnce({ members: [member], nextCursor: 'opaque' })
      .mockRejectedValueOnce(new RoleError(code));
    await open(api, namesReader());
    expandRole();
    await names();
    click('Cargar más miembros');
    await screen.findByText(new RoleError(code).message);
    expect(screen.queryByText('Alex')).toBeNull();
    expect(screen.queryByText('Sin miembros asignados.')).toBeNull();
  },
);

it.each(['omission', 'failure'] as const)(
  'keeps authorized membership rows with safe fallback after name %s',
  async (kind) => {
    const api = memberService();
    const reader = vi.fn<ProfileNamesReader>();
    if (kind === 'omission') reader.mockResolvedValue(new Map());
    else reader.mockRejectedValue(new Error('private Users exception'));
    await open(api, reader);
    expandRole();
    expect(
      await within(members()).findAllByText('Nombre no disponible'),
    ).toHaveLength(2);
    expect(screen.queryByText(/private Users/)).toBeNull();
    expect(api.listMembers).toHaveBeenCalledTimes(1);
  },
);

it.each(['members', 'names'] as const)(
  'retires late %s responses when choosing another role',
  async (kind) => {
    const api = memberService();
    const reader = namesReader();
    const page = deferred<RoleMemberPage>();
    const result = deferred<ReadonlyMap<string, string>>();
    if (kind === 'members') api.listMembers.mockReturnValueOnce(page.promise);
    else reader.mockReturnValueOnce(result.promise);
    await open(api, reader);
    expandRole();
    if (kind === 'names')
      await waitFor(() => expect(reader).toHaveBeenCalledTimes(1));
    const signal =
      kind === 'members'
        ? api.listMembers.mock.calls[0][3]
        : reader.mock.calls[0][1];
    expandRole(1);
    expect(signal.aborted).toBe(true);
    await act(async () => {
      page.resolve({ members: [member], nextCursor: null });
      result.resolve(new Map([[member.userId, 'Late name']]));
    });
    expect(screen.queryByText('Late name')).toBeNull();
    expect(roleToggles()[1]).toHaveAttribute('aria-expanded', 'true');
  },
);

it('keeps the selected role through token renewal without another catalog read', async () => {
  const api = memberService();
  await open(api, namesReader());
  expandRole();
  await names();
  act(() => setActiveSession({ ...session, accessToken: 'renewed' }));
  expect(roleToggles()[0]).toHaveAttribute('aria-expanded', 'true');
  expect(api.list).toHaveBeenCalledTimes(1);
});

it.each(['server', 'adapter', 'login', 'logout'] as const)(
  'retires old member reads after %s replacement',
  async (kind) => {
    const api = memberService();
    const reader = namesReader();
    const pending = deferred<RoleMemberPage>();
    api.listMembers.mockReturnValueOnce(pending.promise);
    const { view } = await open(api, reader);
    expandRole();
    const signal = api.listMembers.mock.calls[0][3];
    if (kind === 'login')
      act(() =>
        setActiveSession({
          ...session,
          identity: { ...session.identity, sessionId: 'new-login' },
        }),
      );
    if (kind === 'logout') act(() => clearActiveSession());
    view.rerender(
      <RolesPanel
        serverId={kind === 'server' ? otherServerId : serverId}
        adapter={kind === 'adapter' ? memberService() : api}
        namesReader={reader}
      />,
    );
    expect(signal.aborted).toBe(true);
    await act(async () =>
      pending.resolve({ members: [member], nextCursor: null }),
    );
    expect(screen.queryByText('Alex')).toBeNull();
  },
);
