import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setActiveSession, clearActiveSession } from '../auth/activeSession';
import { useOwnServerRoles } from './useOwnServerRoles';
import {
  memberAdapter,
  assignmentPage,
  membershipId,
} from './memberRoleTestFixtures';
import {
  session,
  serverId,
  role,
  secondRole,
  roleId,
  secondRoleId,
  deferred,
} from './testFixtures';
import type { ServerMembership } from '../servers/membership';

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});
function fixtures() {
  const adapter = {
    ...memberAdapter(),
    list: vi.fn(async () => ({ roles: [role, secondRole], nextCursor: null })),
    create: vi.fn(),
    selectDefault: vi.fn(),
    replacePermissions: vi.fn(),
    delete: vi.fn(),
  };
  const membership = {
    current: vi.fn(async () => ({ serverId, membershipId, isOwner: false })),
    leave: vi.fn(),
  };
  return { adapter, membership };
}
it('collects compatible assignment pages and never enumerates or changes members', async () => {
  const { adapter, membership } = fixtures();
  vi.mocked(adapter.readMemberRoles)
    .mockResolvedValueOnce({ ...assignmentPage, nextCursor: 'next' })
    .mockResolvedValueOnce({
      ...assignmentPage,
      assignedRoleIds: [secondRoleId],
    });
  const { result } = renderHook(() =>
    useOwnServerRoles(serverId, membership, adapter),
  );
  await waitFor(() => expect(result.current.complete).toBe(true));
  expect(result.current.roles.map((r) => r.id)).toEqual([roleId, secondRoleId]);
  expect(adapter.listMembers).not.toHaveBeenCalled();
  expect(adapter.assignRole).not.toHaveBeenCalled();
  expect(adapter.removeRole).not.toHaveBeenCalled();
});
it('shows no inferred default role when self has no explicit assignments', async () => {
  const { adapter, membership } = fixtures();
  adapter.list.mockResolvedValue({
    roles: [{ ...role, isDefault: true }],
    nextCursor: null,
  });
  vi.mocked(adapter.readMemberRoles).mockResolvedValue({
    ...assignmentPage,
    assignedRoleIds: [],
  });
  const { result } = renderHook(() =>
    useOwnServerRoles(serverId, membership, adapter),
  );
  await waitFor(() => expect(result.current.complete).toBe(true));
  expect(result.current.roles).toEqual([]);
});
it('aborts membership discovery and ignores its late result after logout', async () => {
  const { adapter, membership } = fixtures();
  const pending = deferred<ServerMembership>();
  membership.current.mockReturnValue(pending.promise);
  const { result } = renderHook(() =>
    useOwnServerRoles(serverId, membership, adapter),
  );
  await waitFor(() => expect(membership.current).toHaveBeenCalledOnce());
  act(() => clearActiveSession());
  await act(async () =>
    pending.resolve({ serverId, membershipId, isOwner: false }),
  );
  expect(result.current.complete).toBe(false);
  expect(result.current.roles).toEqual([]);
  expect(adapter.readMemberRoles).not.toHaveBeenCalled();
});
