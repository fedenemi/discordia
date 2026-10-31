import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import type { MembershipAdapter } from '../servers/membership';
import {
  assignmentPage,
  memberAdapter,
  membershipId,
  presentation,
} from './memberRoleTestFixtures';
import { role, secondRole, serverId, session } from './testFixtures';
import { useRoleOrderAuthority } from './useRoleOrderAuthority';

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

function membership(isOwner = false): MembershipAdapter {
  return {
    current: vi.fn(async () => ({ serverId, membershipId, isOwner })),
    leave: vi.fn(async () => undefined),
  };
}

it('proves a manager and derives the strongest explicit hierarchy ceiling', async () => {
  const assignments = memberAdapter();
  const membershipAdapter = membership();
  vi.mocked(assignments.readMemberRoles).mockResolvedValue({
    ...assignmentPage,
    accessVersion: '7',
    assignedRoleIds: [role.id],
    permissionPresentation: {
      ...presentation,
      explicitGrants: ['manage_roles'],
      eligibility: { ...presentation.eligibility, manage_roles: true },
    },
  });
  const { result } = renderHook(() =>
    useRoleOrderAuthority({
      serverId,
      roles: [role, secondRole],
      catalogComplete: true,
      catalogAccessVersion: '7',
      membership: membershipAdapter,
      assignments,
    }),
  );
  await waitFor(() => expect(result.current.authority.ready).toBe(true));
  expect(result.current.authority).toMatchObject({
    canManageRoles: true,
    isOwner: false,
    strongestAssignedPosition: 1,
    effectivePermissions: ['manage_roles'],
  });
});

it('does not use mismatched catalog and assignment revisions as authority', async () => {
  const assignments = memberAdapter();
  const membershipAdapter = membership(true);
  vi.mocked(assignments.readMemberRoles).mockResolvedValue({
    ...assignmentPage,
    accessVersion: '6',
  });
  const { result } = renderHook(() =>
    useRoleOrderAuthority({
      serverId,
      roles: [role, secondRole],
      catalogComplete: true,
      catalogAccessVersion: '7',
      membership: membershipAdapter,
      assignments,
    }),
  );
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.authority.ready).toBe(false);
  expect(result.current.authority.canManageRoles).toBe(false);
});

it('stays unavailable when the role workspace has no membership boundary', () => {
  const { result } = renderHook(() =>
    useRoleOrderAuthority({
      serverId,
      roles: [role, secondRole],
      catalogComplete: true,
      catalogAccessVersion: '7',
    }),
  );
  expect(result.current.authority.ready).toBe(false);
  expect(result.current.authority.canManageRoles).toBe(false);
});
