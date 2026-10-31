import { act } from 'react';
import { expect, it, vi } from 'vitest';
import type { MembershipAdapter, RolesAdapter } from '@discordia/shared';
import {
  assignmentPage,
  memberAdapter,
  membershipId,
} from '../../../../../packages/shared/src/roles/memberRoleTestFixtures';
import {
  role,
  secondRole,
  serverId,
} from '../../../../../packages/shared/src/roles/testFixtures';
import {
  click,
  control,
  controls,
  open,
  roleService,
  text,
} from '../../../tests/roleWorkspace';
import { nativePresentation } from '../../../tests/nativePresentation';

const base = {
  ...role,
  id: '55555555-5555-4555-8555-555555555555',
  name: 'Base',
  hierarchyPosition: 0,
  isDefault: true,
};
const movableRole = { ...role, name: 'Moderators' };
const lowerRole = { ...secondRole, name: 'Helpers' };

function setup() {
  const api = roleService();
  const reordered = [
    base,
    { ...lowerRole, hierarchyPosition: 1 },
    { ...movableRole, hierarchyPosition: 2, version: 2 },
  ];
  api.list
    .mockResolvedValueOnce({
      roles: [base, movableRole, lowerRole],
      accessVersion: '7',
      nextCursor: null,
    })
    .mockResolvedValue({
      roles: reordered,
      accessVersion: '8',
      nextCursor: null,
    });
  const reorder = vi
    .fn<NonNullable<RolesAdapter['reorder']>>()
    .mockResolvedValue({ role: reordered[2], accessVersion: '8' });
  Object.assign(api, { reorder });
  const assignments = { ...api, ...memberAdapter() };
  vi.mocked(assignments.readMemberRoles)
    .mockResolvedValueOnce({ ...assignmentPage, accessVersion: '7' })
    .mockResolvedValue({ ...assignmentPage, accessVersion: '8' });
  const membership: MembershipAdapter = {
    current: vi.fn(async () => ({ serverId, membershipId, isOwner: true })),
    leave: vi.fn(async () => undefined),
  };
  return { api, reorder, assignments, membership };
}

it('confirms one TalkBack-accessible move and reloads Servers order', async () => {
  const fixture = setup();
  const view = await open(fixture.api, {
    assignmentsAdapter: fixture.assignments,
    membershipAdapter: fixture.membership,
  });
  await vi.waitFor(() =>
    expect(controls(view.root, `Mover ${movableRole.name} hacia abajo`)).toHaveLength(1),
  );
  await click(view.root, `Mover ${movableRole.name} hacia abajo`);
  expect(fixture.reorder).not.toHaveBeenCalled();
  expect(text(view.root)).toContain(`después de ${lowerRole.name}`);
  nativePresentation.AccessibilityInfo.setAccessibilityFocus.mockClear();
  await click(view.root, 'Confirmar movimiento');
  await vi.waitFor(() =>
    expect(fixture.reorder).toHaveBeenCalledExactlyOnceWith(
      serverId,
      { roleId: movableRole.id, beforeRoleId: null, accessVersion: '7' },
      expect.any(AbortSignal),
    ),
  );
  await vi.waitFor(() =>
    expect(text(view.root)).toContain('Servers confirmó el nuevo orden'),
  );
  expect(fixture.api.list).toHaveBeenCalledTimes(2);
  expect(nativePresentation.AccessibilityInfo.setAccessibilityFocus).toHaveBeenCalled();
});

it('labels the fixed base and cancels without a request', async () => {
  const fixture = setup();
  const view = await open(fixture.api, {
    assignmentsAdapter: fixture.assignments,
    membershipAdapter: fixture.membership,
  });
  await vi.waitFor(() =>
    expect(text(view.root)).toContain('Rol base: su posición es fija.'),
  );
  await click(view.root, `Mover ${movableRole.name} hacia abajo`);
  await click(view.root, 'Cancelar movimiento');
  expect(fixture.reorder).not.toHaveBeenCalled();
  expect(controls(view.root, 'Confirmar movimiento')).toHaveLength(0);
  await act(async () => {
    expect(control(view.root, `Mover ${movableRole.name} hacia abajo`)).toBeTruthy();
  });
});
