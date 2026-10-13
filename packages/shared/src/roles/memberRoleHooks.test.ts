import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  useMemberRoleAssignments,
  useRoleManagementMembers,
} from './memberRoleHooks';
import type {
  MemberRoleChangeResult,
  MemberRolePage,
  ServerMemberPage,
} from './memberRoles';
import { RoleError } from './roles';
import {
  assignmentPage,
  change,
  cursor,
  memberAdapter,
  memberPage,
  membershipId,
  otherMembershipId,
  presentation,
  targetUserId,
} from './memberRoleTestFixtures';
import {
  deferred,
  otherServerId,
  roleId,
  secondRoleId,
  serverId,
  session,
} from './testFixtures';

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

describe('role management membership discovery', () => {
  it('loads one page, preserves service order, deduplicates continuations and explicitly refreshes', async () => {
    const api = memberAdapter();
    const first = deferred<ServerMemberPage>();
    const next = deferred<ServerMemberPage>();
    const other = {
      membershipId: otherMembershipId,
      userId: session.identity.userId,
    };
    vi.mocked(api.listMembers)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(next.promise)
      .mockResolvedValueOnce({ ...memberPage, members: [], nextCursor: null });
    const { result } = renderHook(() =>
      useRoleManagementMembers(serverId, api),
    );
    expect(result.current).toMatchObject({
      members: [],
      loading: true,
      loaded: false,
      loadingMore: false,
      complete: false,
      stale: false,
    });
    await act(async () =>
      first.resolve({ ...memberPage, members: [other], nextCursor: cursor }),
    );
    expect(result.current.members).toEqual([other]);
    expect(result.current.complete).toBe(false);
    act(() => {
      void result.current.loadMore();
      void result.current.loadMore();
    });
    expect(api.listMembers).toHaveBeenCalledTimes(2);
    expect(result.current.loadingMore).toBe(true);
    await act(async () =>
      next.resolve({ ...memberPage, members: [other, ...memberPage.members] }),
    );
    expect(result.current.members).toEqual([other, ...memberPage.members]);
    expect(result.current).toMatchObject({
      complete: true,
      hasMore: false,
      accessVersion: '1',
      stale: false,
    });
    await act(async () => result.current.loadMore());
    expect(api.listMembers).toHaveBeenCalledTimes(2);
    await act(async () => result.current.refresh());
    expect(api.listMembers).toHaveBeenLastCalledWith(
      serverId,
      null,
      expect.any(AbortSignal),
    );
    expect(result.current).toMatchObject({
      members: [],
      complete: true,
      loaded: true,
    });
  });
  it.each(['version_conflict', 'invalid_cursor'] as const)(
    'discards incompatible discovery on %s and stops continuation until refresh',
    async (code) => {
      const api = memberAdapter();
      vi.mocked(api.listMembers)
        .mockResolvedValueOnce({ ...memberPage, nextCursor: cursor })
        .mockRejectedValueOnce(new RoleError(code))
        .mockResolvedValueOnce(memberPage);
      const { result } = renderHook(() =>
        useRoleManagementMembers(serverId, api),
      );
      await waitFor(() => expect(result.current.loaded).toBe(true));
      await act(async () => result.current.loadMore());
      expect(result.current).toMatchObject({
        members: [],
        complete: false,
        hasMore: false,
        error: { code },
      });
      await act(async () => result.current.loadMore());
      expect(api.listMembers).toHaveBeenCalledTimes(2);
      await act(async () => result.current.refresh());
      expect(result.current.complete).toBe(true);
    },
  );
  it.each([
    { accessVersion: '2' },
    { serverId: otherServerId },
    { nextCursor: cursor },
    { members: [{ membershipId, userId: session.identity.userId }] },
  ])(
    'rejects contradictory/nonprogressing discovery page %#',
    async (patch) => {
      const api = memberAdapter();
      vi.mocked(api.listMembers)
        .mockResolvedValueOnce({ ...memberPage, nextCursor: cursor })
        .mockResolvedValueOnce({ ...memberPage, ...patch });
      const { result } = renderHook(() =>
        useRoleManagementMembers(serverId, api),
      );
      await waitFor(() => expect(result.current.loaded).toBe(true));
      await act(async () => result.current.loadMore());
      expect(result.current.members).toEqual([]);
      expect(result.current.complete).toBe(false);
      expect(result.current.hasMore).toBe(false);
      expect(result.current.error).toBeInstanceOf(RoleError);
    },
  );
  it('retains authorized discovery as stale after transient failure and retries from page one', async () => {
    const api = memberAdapter();
    vi.mocked(api.listMembers)
      .mockResolvedValueOnce(memberPage)
      .mockRejectedValueOnce(new RoleError('network_error'))
      .mockResolvedValueOnce(memberPage);
    const { result } = renderHook(() =>
      useRoleManagementMembers(serverId, api),
    );
    await waitFor(() => expect(result.current.complete).toBe(true));
    await act(async () => result.current.refresh());
    expect(result.current).toMatchObject({
      members: memberPage.members,
      stale: true,
      complete: false,
      error: { code: 'network_error' },
    });
    await act(async () => result.current.refresh());
    expect(result.current.stale).toBe(false);
    expect(result.current.complete).toBe(true);
  });
  it.each(['session_expired', 'forbidden', 'unavailable'] as const)(
    'clears protected discovery after %s',
    async (code) => {
      const api = memberAdapter();
      vi.mocked(api.listMembers)
        .mockResolvedValueOnce(memberPage)
        .mockRejectedValueOnce(new RoleError(code));
      const { result } = renderHook(() =>
        useRoleManagementMembers(serverId, api),
      );
      await waitFor(() => expect(result.current.loaded).toBe(true));
      await act(async () => result.current.refresh());
      expect(result.current.members).toEqual([]);
      expect(result.current.complete).toBe(false);
      expect(result.current.error?.code).toBe(code);
    },
  );
  it('never invokes an injected adapter without a session; a new login loads afresh', async () => {
    clearActiveSession();
    const api = memberAdapter();
    const { result } = renderHook(() =>
      useRoleManagementMembers(serverId, api),
    );
    await waitFor(() =>
      expect(result.current.error?.code).toBe('session_expired'),
    );
    await act(async () => {
      await result.current.loadMore();
      await result.current.refresh();
    });
    expect(api.listMembers).not.toHaveBeenCalled();
    act(() => setActiveSession(session));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(api.listMembers).toHaveBeenCalledTimes(1);
  });
});

describe('selected member assignment observations', () => {
  it('null selection performs no member read or mutation', async () => {
    const api = memberAdapter();
    const { result } = renderHook(() =>
      useMemberRoleAssignments(serverId, null, api),
    );
    expect(result.current).toMatchObject({
      membershipId: null,
      assignedRoleIds: [],
      loaded: false,
      loading: false,
      complete: false,
    });
    await act(async () => {
      await result.current.loadMore();
      await result.current.refresh();
      await result.current.assignRole(roleId);
      await result.current.removeRole(roleId);
    });
    expect(api.readMemberRoles).not.toHaveBeenCalled();
    expect(api.assignRole).not.toHaveBeenCalled();
    expect(api.removeRole).not.toHaveBeenCalled();
  });
  it('exposes loading and completes an empty zero-role member without inferring a default or grants', async () => {
    const api = memberAdapter();
    const first = deferred<MemberRolePage>();
    vi.mocked(api.readMemberRoles).mockReturnValueOnce(first.promise);
    const { result } = renderHook(() =>
      useMemberRoleAssignments(serverId, membershipId, api),
    );
    expect(result.current).toMatchObject({
      assignedRoleIds: [],
      loaded: false,
      loading: true,
      complete: false,
    });
    const empty = {
      ...assignmentPage,
      assignedRoleIds: [],
      permissionPresentation: {
        ...presentation,
        explicitGrants: [],
        isOwner: true,
      },
    };
    await act(async () => first.resolve(empty));
    expect(result.current).toMatchObject({
      membershipId,
      userId: targetUserId,
      assignedRoleIds: [],
      accessVersion: '1',
      permissionPresentation: empty.permissionPresentation,
      loaded: true,
      loading: false,
      complete: true,
      hasMore: false,
    });
    expect(api.readMemberRoles).toHaveBeenCalledExactlyOnceWith(
      serverId,
      membershipId,
      null,
      expect.any(AbortSignal),
    );
  });
  it('accumulates >50 compatible IDs, keeps terminal-page IDs, and replaces equal-version mute presentation', async () => {
    const api = memberAdapter();
    const ids = Array.from(
      { length: 51 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    );
    const muted = {
      ...presentation,
      restrictedPermissions: ['send_messages', 'speak'] as const,
      muteExpiresAt: '2026-10-08T12:01:00Z',
      eligibility: {
        ...presentation.eligibility,
        send_messages: false,
        speak: false,
      },
    };
    const expired = { ...presentation, evaluatedAt: '2026-10-08T12:01:01Z' };
    vi.mocked(api.readMemberRoles)
      .mockResolvedValueOnce({
        ...assignmentPage,
        assignedRoleIds: ids.slice(0, 50),
        nextCursor: cursor,
        permissionPresentation: muted,
        accessVersion: '9007199254740993',
      })
      .mockResolvedValueOnce({
        ...assignmentPage,
        assignedRoleIds: ids.slice(50),
        permissionPresentation: expired,
        accessVersion: '9007199254740993',
      });
    const { result } = renderHook(() =>
      useMemberRoleAssignments(serverId, membershipId, api),
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.complete).toBe(false);
    expect(result.current.permissionPresentation).toEqual(muted);
    await act(async () => result.current.loadMore());
    expect(result.current.assignedRoleIds).toEqual(ids);
    expect(result.current.complete).toBe(true);
    expect(result.current.accessVersion).toBe('9007199254740993');
    expect(result.current.permissionPresentation).toEqual(expired);
    await act(async () => result.current.loadMore());
    expect(api.readMemberRoles).toHaveBeenCalledTimes(2);
  });
  it('locks same-turn loadMore and exposes loadingMore while requesting exactly one continuation', async () => {
    const api = memberAdapter();
    const next = deferred<MemberRolePage>();
    vi.mocked(api.readMemberRoles)
      .mockResolvedValueOnce({ ...assignmentPage, nextCursor: cursor })
      .mockReturnValueOnce(next.promise);
    const { result } = renderHook(() =>
      useMemberRoleAssignments(serverId, membershipId, api),
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => {
      void result.current.loadMore();
      void result.current.loadMore();
    });
    expect(result.current.loadingMore).toBe(true);
    expect(api.readMemberRoles).toHaveBeenCalledTimes(2);
    await act(async () =>
      next.resolve({ ...assignmentPage, assignedRoleIds: [secondRoleId] }),
    );
    expect(result.current.assignedRoleIds).toEqual([roleId, secondRoleId]);
    expect(result.current.complete).toBe(true);
  });
  it.each(['version_conflict', 'invalid_cursor'] as const)(
    'discards accumulated IDs after %s and requires explicit first-page recovery',
    async (code) => {
      const api = memberAdapter();
      vi.mocked(api.readMemberRoles)
        .mockResolvedValueOnce({ ...assignmentPage, nextCursor: cursor })
        .mockRejectedValueOnce(new RoleError(code))
        .mockResolvedValueOnce({
          ...assignmentPage,
          accessVersion: '2',
          assignedRoleIds: [],
        });
      const { result } = renderHook(() =>
        useMemberRoleAssignments(serverId, membershipId, api),
      );
      await waitFor(() => expect(result.current.loaded).toBe(true));
      await act(async () => result.current.loadMore());
      expect(result.current).toMatchObject({
        assignedRoleIds: [],
        complete: false,
        hasMore: false,
        error: { code },
      });
      await act(async () => result.current.loadMore());
      expect(api.readMemberRoles).toHaveBeenCalledTimes(2);
      await act(async () => result.current.refresh());
      expect(api.readMemberRoles).toHaveBeenLastCalledWith(
        serverId,
        membershipId,
        null,
        expect.any(AbortSignal),
      );
      expect(result.current).toMatchObject({
        assignedRoleIds: [],
        accessVersion: '2',
        complete: true,
      });
    },
  );
  it.each([
    { serverId: otherServerId },
    { membershipId: otherMembershipId },
    { userId: session.identity.userId },
    { accessVersion: '2' },
    { nextCursor: cursor },
  ])(
    'does not combine contradictory/nonprogressing selected-member pages %#',
    async (patch) => {
      const api = memberAdapter();
      vi.mocked(api.readMemberRoles)
        .mockResolvedValueOnce({ ...assignmentPage, nextCursor: cursor })
        .mockResolvedValueOnce({
          ...assignmentPage,
          assignedRoleIds: [secondRoleId],
          ...patch,
        });
      const { result } = renderHook(() =>
        useMemberRoleAssignments(serverId, membershipId, api),
      );
      await waitFor(() => expect(result.current.loaded).toBe(true));
      await act(async () => result.current.loadMore());
      expect(result.current.assignedRoleIds).toEqual([]);
      expect(result.current.complete).toBe(false);
      expect(result.current.hasMore).toBe(false);
      expect(result.current.error).toBeInstanceOf(RoleError);
      await act(async () => result.current.loadMore());
      expect(api.readMemberRoles).toHaveBeenCalledTimes(2);
    },
  );
  it.each(['network_error', 'service_unavailable'] as const)(
    'retains authorized observations as stale/incomplete after %s',
    async (code) => {
      const api = memberAdapter();
      vi.mocked(api.readMemberRoles)
        .mockResolvedValueOnce(assignmentPage)
        .mockRejectedValueOnce(new RoleError(code))
        .mockResolvedValueOnce(assignmentPage);
      const { result } = renderHook(() =>
        useMemberRoleAssignments(serverId, membershipId, api),
      );
      await waitFor(() => expect(result.current.complete).toBe(true));
      await act(async () => result.current.refresh());
      expect(result.current).toMatchObject({
        assignedRoleIds: [roleId],
        permissionPresentation: presentation,
        stale: true,
        complete: false,
        error: { code },
      });
      await act(async () => result.current.refresh());
      expect(result.current.complete).toBe(true);
      expect(result.current.stale).toBe(false);
    },
  );
  it.each(['session_expired', 'forbidden', 'unavailable'] as const)(
    'clears selected identity and presentation after denied read %s',
    async (code) => {
      const api = memberAdapter();
      vi.mocked(api.readMemberRoles)
        .mockResolvedValueOnce(assignmentPage)
        .mockRejectedValueOnce(new RoleError(code));
      const { result } = renderHook(() =>
        useMemberRoleAssignments(serverId, membershipId, api),
      );
      await waitFor(() => expect(result.current.loaded).toBe(true));
      await act(async () => result.current.refresh());
      expect(result.current.assignedRoleIds).toEqual([]);
      expect(result.current.permissionPresentation).toBeUndefined();
      expect(result.current.userId).toBeUndefined();
      expect(result.current.accessVersion).toBeUndefined();
      expect(result.current.complete).toBe(false);
    },
  );
  it('recovers from initial error by explicit refresh without a retry loop', async () => {
    const api = memberAdapter();
    vi.mocked(api.readMemberRoles)
      .mockRejectedValueOnce(new RoleError('network_error'))
      .mockResolvedValueOnce(assignmentPage);
    const { result } = renderHook(() =>
      useMemberRoleAssignments(serverId, membershipId, api),
    );
    await waitFor(() =>
      expect(result.current.error?.code).toBe('network_error'),
    );
    expect(result.current.loaded).toBe(false);
    expect(api.readMemberRoles).toHaveBeenCalledTimes(1);
    await act(async () => result.current.refresh());
    expect(result.current.complete).toBe(true);
    expect(result.current.error).toBeUndefined();
  });
});

describe('member pair mutations and authoritative reconciliation', () => {
  it.each(['assignRole', 'removeRole'] as const)(
    '%s keeps commit acknowledgement separate while refreshing one first page',
    async (operation) => {
      const api = memberAdapter();
      const committed = { ...change, assigned: operation === 'assignRole' };
      const read = deferred<MemberRolePage>();
      vi.mocked(api[operation]).mockResolvedValueOnce(committed);
      vi.mocked(api.readMemberRoles)
        .mockResolvedValueOnce(assignmentPage)
        .mockReturnValueOnce(read.promise);
      const { result } = renderHook(() =>
        useMemberRoleAssignments(serverId, membershipId, api),
      );
      await waitFor(() => expect(result.current.complete).toBe(true));
      let action!: Promise<void>;
      act(() => {
        action = result.current[operation](roleId);
      });
      await waitFor(() => expect(api.readMemberRoles).toHaveBeenCalledTimes(2));
      expect(result.current).toMatchObject({
        lastMutation: committed,
        busy: true,
        complete: false,
      });
      await act(async () => {
        read.resolve({
          ...assignmentPage,
          accessVersion: '2',
          assignedRoleIds: [secondRoleId],
          nextCursor: cursor,
        });
        await action;
      });
      expect(result.current).toMatchObject({
        lastMutation: committed,
        assignedRoleIds: [secondRoleId],
        accessVersion: '2',
        busy: false,
        uncertain: false,
        complete: false,
        hasMore: true,
      });
      expect(api[operation]).toHaveBeenCalledExactlyOnceWith(
        serverId,
        membershipId,
        roleId,
        expect.any(AbortSignal),
      );
      expect(api.readMemberRoles).toHaveBeenLastCalledWith(
        serverId,
        membershipId,
        null,
        expect.any(AbortSignal),
      );
    },
  );
  it('permits intentional checked duplicate grants and absent removals without create-style reset/acknowledgement guards', async () => {
    const api = memberAdapter();
    vi.mocked(api.readMemberRoles).mockResolvedValue({
      ...assignmentPage,
      accessVersion: '2',
    });
    const { result } = renderHook(() =>
      useMemberRoleAssignments(serverId, membershipId, api),
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => result.current.assignRole(roleId));
    await act(async () => result.current.assignRole(roleId));
    await act(async () => result.current.removeRole(roleId));
    await act(async () => result.current.removeRole(roleId));
    expect(api.assignRole).toHaveBeenCalledTimes(2);
    expect(api.removeRole).toHaveBeenCalledTimes(2);
    expect(api.readMemberRoles).toHaveBeenCalledTimes(5);
    expect(result.current.lastMutation).toMatchObject({ assigned: false });
  });
  it('preserves overlapping grants until Servers removes the final explicit source', async () => {
    const api = memberAdapter();
    const grants = {
      ...presentation,
      explicitGrants: ['view_channels'] as const,
    };
    vi.mocked(api.readMemberRoles)
      .mockResolvedValueOnce({
        ...assignmentPage,
        assignedRoleIds: [roleId, secondRoleId],
        permissionPresentation: grants,
      })
      .mockResolvedValueOnce({
        ...assignmentPage,
        accessVersion: '2',
        assignedRoleIds: [secondRoleId],
        permissionPresentation: grants,
      })
      .mockResolvedValueOnce({
        ...assignmentPage,
        accessVersion: '3',
        assignedRoleIds: [],
        permissionPresentation: {
          ...presentation,
          explicitGrants: [],
          eligibility: { ...presentation.eligibility, view_channels: false },
        },
      });
    vi.mocked(api.removeRole)
      .mockResolvedValueOnce({ ...change, assigned: false })
      .mockResolvedValueOnce({
        ...change,
        assigned: false,
        roleId: secondRoleId,
        accessVersion: '3',
      });
    const { result } = renderHook(() =>
      useMemberRoleAssignments(serverId, membershipId, api),
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => result.current.removeRole(roleId));
    expect(result.current.assignedRoleIds).toEqual([secondRoleId]);
    expect(result.current.permissionPresentation).toEqual(grants);
    await act(async () => result.current.removeRole(secondRoleId));
    expect(result.current.assignedRoleIds).toEqual([]);
    expect(result.current.permissionPresentation?.explicitGrants).toEqual([]);
  });
  it('takes a synchronous mutation lock across different roles and suppresses external reads through reconciliation', async () => {
    const api = memberAdapter();
    const mutation = deferred<MemberRoleChangeResult>();
    const read = deferred<MemberRolePage>();
    vi.mocked(api.assignRole).mockReturnValueOnce(mutation.promise);
    vi.mocked(api.readMemberRoles)
      .mockResolvedValueOnce({ ...assignmentPage, nextCursor: cursor })
      .mockReturnValueOnce(read.promise);
    const { result } = renderHook(() =>
      useMemberRoleAssignments(serverId, membershipId, api),
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));
    let action!: Promise<void>;
    act(() => {
      action = result.current.assignRole(roleId);
      void result.current.assignRole(secondRoleId);
      void result.current.removeRole(roleId);
      void result.current.loadMore();
      void result.current.refresh();
    });
    expect(api.assignRole).toHaveBeenCalledTimes(1);
    expect(api.removeRole).not.toHaveBeenCalled();
    expect(api.readMemberRoles).toHaveBeenCalledTimes(1);
    expect(result.current.complete).toBe(false);
    await act(async () => mutation.resolve(change));
    act(() => {
      void result.current.assignRole(secondRoleId);
      void result.current.refresh();
      void result.current.loadMore();
    });
    expect(api.assignRole).toHaveBeenCalledTimes(1);
    expect(api.readMemberRoles).toHaveBeenCalledTimes(2);
    await act(async () => {
      read.resolve({ ...assignmentPage, accessVersion: '2' });
      await action;
    });
    expect(result.current.busy).toBe(false);
    expect(result.current.complete).toBe(true);
  });
  it('retires a pending pre-mutation read so a late old snapshot cannot overwrite fresh state', async () => {
    const api = memberAdapter();
    const old = deferred<MemberRolePage>();
    vi.mocked(api.readMemberRoles)
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({
        ...assignmentPage,
        accessVersion: '2',
        assignedRoleIds: [secondRoleId],
      });
    const { result } = renderHook(() =>
      useMemberRoleAssignments(serverId, membershipId, api),
    );
    await act(async () => result.current.assignRole(roleId));
    expect(vi.mocked(api.readMemberRoles).mock.calls[0][3].aborted).toBe(true);
    expect(result.current.assignedRoleIds).toEqual([secondRoleId]);
    await act(async () => old.resolve(assignmentPage));
    expect(result.current.assignedRoleIds).toEqual([secondRoleId]);
    expect(result.current.accessVersion).toBe('2');
  });
  it.each(['network_error', 'cancelled'] as const)(
    'keeps successful commit when refresh fails with %s',
    async (code) => {
      const api = memberAdapter();
      vi.mocked(api.readMemberRoles)
        .mockResolvedValueOnce(assignmentPage)
        .mockRejectedValueOnce(new RoleError(code))
        .mockResolvedValueOnce({ ...assignmentPage, accessVersion: '2' });
      const { result } = renderHook(() =>
        useMemberRoleAssignments(serverId, membershipId, api),
      );
      await waitFor(() => expect(result.current.loaded).toBe(true));
      await act(async () => result.current.assignRole(roleId));
      expect(result.current).toMatchObject({
        lastMutation: change,
        uncertain: false,
        stale: true,
        complete: false,
        refreshError: { code },
      });
      expect(result.current.mutationError).toBeUndefined();
      expect(api.assignRole).toHaveBeenCalledTimes(1);
      await act(async () => result.current.refresh());
      expect(result.current.lastMutation).toEqual(change);
      expect(result.current.refreshError).toBeUndefined();
      expect(api.assignRole).toHaveBeenCalledTimes(1);
    },
  );
  it('reconciles uncertain dispatch through a read without inventing acknowledgement or replaying, then allows explicit retry', async () => {
    const api = memberAdapter();
    vi.mocked(api.assignRole)
      .mockRejectedValueOnce(new RoleError('assignment_uncertain'))
      .mockResolvedValueOnce(change);
    vi.mocked(api.readMemberRoles)
      .mockResolvedValueOnce(assignmentPage)
      .mockResolvedValue({
        ...assignmentPage,
        accessVersion: '2',
        assignedRoleIds: [secondRoleId],
      });
    const { result } = renderHook(() =>
      useMemberRoleAssignments(serverId, membershipId, api),
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => result.current.assignRole(roleId));
    expect(result.current).toMatchObject({
      uncertain: true,
      mutationError: { code: 'assignment_uncertain' },
      assignedRoleIds: [secondRoleId],
      complete: true,
      stale: false,
    });
    expect(result.current.lastMutation).toBeUndefined();
    expect(api.assignRole).toHaveBeenCalledTimes(1);
    expect(api.readMemberRoles).toHaveBeenCalledTimes(2);
    await act(async () => result.current.refresh());
    expect(result.current.uncertain).toBe(true);
    expect(api.assignRole).toHaveBeenCalledTimes(1);
    await act(async () => result.current.assignRole(roleId));
    expect(api.assignRole).toHaveBeenCalledTimes(2);
    expect(result.current.lastMutation).toEqual(change);
    expect(result.current.uncertain).toBe(false);
  });
  it.each(['1', '9007199254740990'] as const)(
    'rejects refresh revision %s below a safe acknowledged commit without rounded comparison',
    async (accessVersion) => {
      const api = memberAdapter();
      const commit = { ...change, accessVersion: '9007199254740991' };
      vi.mocked(api.assignRole).mockResolvedValueOnce(commit);
      vi.mocked(api.readMemberRoles)
        .mockResolvedValueOnce(assignmentPage)
        .mockResolvedValueOnce({ ...assignmentPage, accessVersion })
        .mockResolvedValueOnce({
          ...assignmentPage,
          accessVersion: '9007199254740993',
        });
      const { result } = renderHook(() =>
        useMemberRoleAssignments(serverId, membershipId, api),
      );
      await waitFor(() => expect(result.current.loaded).toBe(true));
      await act(async () => result.current.assignRole(roleId));
      expect(result.current).toMatchObject({
        lastMutation: commit,
        stale: true,
        complete: false,
        refreshError: { code: 'version_conflict' },
      });
      await act(async () => result.current.refresh());
      expect(result.current.accessVersion).toBe('9007199254740993');
      expect(result.current.complete).toBe(true);
      expect(api.assignRole).toHaveBeenCalledTimes(1);
    },
  );
  it.each(['session_expired', 'forbidden', 'unavailable'] as const)(
    'clears protected state on denied mutation %s without refreshing or replay',
    async (code) => {
      const api = memberAdapter();
      vi.mocked(api.assignRole).mockRejectedValueOnce(new RoleError(code));
      const { result } = renderHook(() =>
        useMemberRoleAssignments(serverId, membershipId, api),
      );
      await waitFor(() => expect(result.current.loaded).toBe(true));
      await act(async () => result.current.assignRole(roleId));
      expect(result.current.assignedRoleIds).toEqual([]);
      expect(result.current.permissionPresentation).toBeUndefined();
      expect(result.current.mutationError?.code).toBe(code);
      expect(result.current.complete).toBe(false);
      expect(api.readMemberRoles).toHaveBeenCalledTimes(1);
    },
  );
  it('keeps safe invalid-input feedback and never exposes an injected adapter exception', async () => {
    const api = memberAdapter();
    vi.mocked(api.assignRole)
      .mockRejectedValueOnce(new RoleError('invalid_input'))
      .mockRejectedValueOnce(new Error('private upstream secret'));
    const { result } = renderHook(() =>
      useMemberRoleAssignments(serverId, membershipId, api),
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => result.current.assignRole(roleId));
    expect(result.current.mutationError?.code).toBe('invalid_input');
    await act(async () => result.current.assignRole(roleId));
    expect(result.current.mutationError).toBeInstanceOf(RoleError);
    expect(result.current.mutationError?.message).not.toContain('private');
  });
});
