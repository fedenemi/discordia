import { act } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  refreshProfileSummaries,
  clearActiveSession,
  setActiveSession,
  RoleError,
} from '@discordia/shared';
import {
  panelFixture,
  firstMember,
  secondMember,
  role,
  secondRole,
  serverId,
  session,
  deferred,
  assignmentPage,
} from '../../../../../scripts/memberRolesPanel.fixtures';
import { MemberRolesPanel } from './MemberRolesPanel';
import { PublicProfileProvider } from '../profile/ConnectedPublicProfile';
import { publicReaderFixture } from '../../../../../packages/shared/src/profile/publicProfile.test-support';

vi.mock('../../core/mobileRolesAdapter', () => ({ mobileRolesAdapter: {} }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const roots: Root[] = [];
beforeEach(() => setActiveSession(session));
afterEach(async () => {
  await act(async () => {
    roots.splice(0).forEach(root => root.unmount());
    clearActiveSession();
  });
});
const text = (node: TestInstance): string =>
  node.children.map(child => (typeof child === 'string' ? child : text(child))).join(' ');
const nodes = (root: TestInstance, type: string) =>
  root.queryAll(node => node.type === type);
const input = (root: TestInstance, label: string) =>
  nodes(root, 'TextInput').find(node => node.props.accessibilityLabel === label)!;
async function click(root: TestInstance, label: string) {
  const node = nodes(root, 'Pressable').find(
    node => (node.props.accessibilityLabel ?? text(node)) === label,
  );
  if (!node) throw new Error(`Missing action: ${label}`);
  await act(async () => {
    if (!node.props.disabled) node.props.onPress();
  });
}
async function show(fixture = panelFixture()) {
  const view = createRoot({ textComponentTypes: ['Text'] });
  roots.push(view);
  await act(async () =>
    view.render(<MemberRolesPanel {...fixture} serverId={serverId} />),
  );
  return { root: view.container, view, fixture };
}
async function expand(root: TestInstance, index = 0) {
  const node = nodes(root, 'Pressable').filter(
    node => node.props.accessibilityState?.expanded !== undefined,
  )[index];
  await act(async () => node.props.onPress());
}
it('shows a searchable inline roster with compact identities and no account IDs', async () => {
  const { root, fixture } = await show();
  expect(nodes(root, 'Modal')).toHaveLength(0);
  expect(input(root, 'Buscar miembros')).toBeDefined();
  expect(text(root)).not.toContain(firstMember.userId);
  expect(fixture.adapter.readMemberRoles).not.toHaveBeenCalled();
});

it('opens the selected member account without transferring membership or role state', async () => {
  const fixture = panelFixture(),
    publicReader = publicReaderFixture();
  const view = createRoot({ textComponentTypes: ['Text'] });
  roots.push(view);
  await act(async () =>
    view.render(
      <PublicProfileProvider adapter={publicReader}>
        <MemberRolesPanel {...fixture} serverId={serverId} />
      </PublicProfileProvider>,
    ),
  );
  const entries = nodes(view.container, 'Pressable').filter(node =>
    /^Ver perfil/.test(node.props.accessibilityLabel ?? ''),
  );
  expect(entries).toHaveLength(2);
  await act(async () => entries[1].props.onPress());
  expect(publicReader.readProfile.mock.calls[0][0]).toBe(secondMember.userId);
  expect(fixture.adapter.assignRole).not.toHaveBeenCalled();
});
it('expands the exact membership incarnation despite duplicate display names', async () => {
  const { root, fixture } = await show();
  await expand(root, 1);
  expect(vi.mocked(fixture.adapter.readMemberRoles).mock.calls[0][1]).toBe(
    secondMember.membershipId,
  );
  expect(text(root)).toContain('Permisos efectivos');
});
it('filters only the loaded roster by name without issuing another read', async () => {
  const fixture = panelFixture();
  fixture.profileNamesReader.mockResolvedValue(
    new Map([
      [firstMember.userId, 'Alex'],
      [secondMember.userId, 'Blair'],
    ]),
  );
  const { root } = await show(fixture);
  await act(async () => input(root, 'Buscar miembros').props.onChangeText('BLA'));
  expect(text(root)).toContain('Blair');
  expect(text(root)).not.toContain('Alex');
  expect(fixture.adapter.listMembers).toHaveBeenCalledTimes(1);
});
it('assigns a searched role directly to the expanded membership', async () => {
  const { root, fixture } = await show();
  await expand(root);
  await act(async () => input(root, 'Elegí un rol').props.onFocus());
  await click(root, secondRole.name);
  expect(fixture.adapter.assignRole).toHaveBeenCalledWith(
    serverId,
    firstMember.membershipId,
    secondRole.id,
    expect.any(AbortSignal),
  );
});
it('removes an assigned role using the captured membership and role IDs', async () => {
  const { root, fixture } = await show();
  await expand(root);
  await click(root, `Quitar rol ${role.name}`);
  expect(fixture.adapter.removeRole).toHaveBeenCalledWith(
    serverId,
    firstMember.membershipId,
    role.id,
    expect.any(AbortSignal),
  );
});
it('presents Servers effective permissions rather than deriving them from role names', async () => {
  const fixture = panelFixture();
  vi.mocked(fixture.adapter.readMemberRoles).mockResolvedValue({
    ...assignmentPage,
    permissionPresentation: {
      ...assignmentPage.permissionPresentation!,
      isOwner: true,
      isAdministrator: false,
    },
  });
  const { root } = await show(fixture);
  await expand(root);
  expect(text(root)).toContain('Permisos efectivos');
  expect(text(root)).toMatch(/propietario/i);
});
it('keeps a missing-name member visible and prevents role assignment', async () => {
  const fixture = panelFixture();
  fixture.profileNamesReader.mockResolvedValue(new Map());
  const { root } = await show(fixture);
  await expand(root);
  expect(input(root, 'Elegí un rol').props.editable).toBe(false);
  expect(fixture.adapter.assignRole).not.toHaveBeenCalled();
});
it('locks role actions while an assignment request is pending', async () => {
  const fixture = panelFixture();
  const pending = deferred<Awaited<ReturnType<typeof fixture.adapter.assignRole>>>();
  vi.mocked(fixture.adapter.assignRole).mockReturnValueOnce(pending.promise);
  const { root } = await show(fixture);
  await expand(root);
  await act(async () => input(root, 'Elegí un rol').props.onFocus());
  await click(root, secondRole.name);
  expect(input(root, 'Elegí un rol').props.editable).toBe(false);
  expect(
    nodes(root, 'Pressable').find(
      node => node.props.accessibilityLabel === `Quitar rol ${role.name}`,
    )!.props.disabled,
  ).toBe(true);
});
it.each(['forbidden', 'unavailable', 'session_expired'] as const)(
  'does not expose protected assignments after a %s read',
  async code => {
    const fixture = panelFixture();
    vi.mocked(fixture.adapter.readMemberRoles).mockRejectedValue(new RoleError(code));
    const { root } = await show(fixture);
    await expand(root);
    expect(text(root)).toContain(new RoleError(code).message);
    expect(fixture.adapter.assignRole).not.toHaveBeenCalled();
  },
);
it('retires a selected membership read when the server changes', async () => {
  const fixture = panelFixture();
  const pending = deferred<typeof assignmentPage>();
  vi.mocked(fixture.adapter.readMemberRoles).mockReturnValueOnce(pending.promise);
  const { root, view } = await show(fixture);
  await expand(root);
  const signal = vi.mocked(fixture.adapter.readMemberRoles).mock.calls[0][3];
  await act(async () =>
    view.render(
      <MemberRolesPanel {...fixture} serverId="99999999-9999-4999-8999-999999999999" />,
    ),
  );
  expect(signal.aborted).toBe(true);
  await act(async () => pending.resolve(assignmentPage));
  expect(
    nodes(root, 'TextInput').some(
      node => node.props.accessibilityLabel === 'Elegí un rol',
    ),
  ).toBe(false);
});

it('shows and clears custom status in the native member directory after refresh', async () => {
  const fixture = panelFixture();
  let status = 'Studying';
  const summaries = vi.fn(
    async (ids: readonly string[]) =>
      new Map(
        ids.map(id => [
          id,
          { displayName: 'Alex', avatarUrl: null, customStatus: status },
        ]),
      ),
  );
  Object.assign(fixture.profileNamesReader, { readSummaries: summaries });
  const { root } = await show(fixture);
  expect(text(root)).toContain('Studying');
  status = '';
  await act(async () => refreshProfileSummaries(true));
  expect(text(root)).not.toContain('Studying');
  expect(fixture.profileNamesReader).not.toHaveBeenCalled();
});
