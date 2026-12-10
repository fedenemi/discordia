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
import {
  assignmentPage,
  change,
  memberAdapter,
  memberPage,
  membershipId,
  otherMembershipId,
  renewedSession,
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
describe('member state logical session and scope ownership', () => {
  it('retires captured actions from an old selected-member scope', async () => {
    const api = memberAdapter();
    vi.mocked(api.readMemberRoles)
      .mockResolvedValueOnce(assignmentPage)
      .mockResolvedValueOnce({
        ...assignmentPage,
        membershipId: otherMembershipId,
      });
    const { result, rerender } = renderHook(
      ({ selected }) => useMemberRoleAssignments(serverId, selected, api),
      { initialProps: { selected: membershipId } },
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));
    const retired = result.current;
    rerender({ selected: otherMembershipId });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => {
      await retired.assignRole(roleId);
      await retired.removeRole(roleId);
      await retired.refresh();
      await retired.loadMore();
    });
    expect(api.assignRole).not.toHaveBeenCalled();
    expect(api.removeRole).not.toHaveBeenCalled();
    expect(api.readMemberRoles).toHaveBeenCalledTimes(2);
    expect(result.current.membershipId).toBe(otherMembershipId);
  });
  it('aborts discovery on unmount and ignores a late result', async () => {
    const api = memberAdapter();
    const pending = deferred<ServerMemberPage>();
    vi.mocked(api.listMembers).mockReturnValueOnce(pending.promise);
    const { unmount } = renderHook(() =>
      useRoleManagementMembers(serverId, api),
    );
    unmount();
    expect(vi.mocked(api.listMembers).mock.calls[0][2].aborted).toBe(true);
    await act(async () => pending.resolve(memberPage));
    expect(api.listMembers).toHaveBeenCalledTimes(1);
  });
  it.each(['server', 'member', 'adapter', 'login'] as const)(
    'retires late selected-member reads on %s change',
    async (scope) => {
      const api = memberAdapter();
      const replacement = memberAdapter();
      const pending = deferred<MemberRolePage>();
      vi.mocked(api.readMemberRoles)
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValue({
          ...assignmentPage,
          serverId: scope === 'server' ? otherServerId : serverId,
          membershipId: scope === 'member' ? otherMembershipId : membershipId,
          assignedRoleIds: [secondRoleId],
        });
      vi.mocked(replacement.readMemberRoles).mockResolvedValue({
        ...assignmentPage,
        assignedRoleIds: [secondRoleId],
      });
      const { result, rerender } = renderHook(
        ({ server, member, adapter }) =>
          useMemberRoleAssignments(server, member, adapter),
        {
          initialProps: {
            server: serverId,
            member: membershipId,
            adapter: api,
          },
        },
      );
      if (scope === 'login')
        act(() =>
          setActiveSession({
            ...session,
            identity: {
              ...session.identity,
              userId: targetUserId,
              sessionId: otherMembershipId,
            },
          }),
        );
      else
        rerender({
          server: scope === 'server' ? otherServerId : serverId,
          member: scope === 'member' ? otherMembershipId : membershipId,
          adapter: scope === 'adapter' ? replacement : api,
        });
      await waitFor(() =>
        expect(result.current.assignedRoleIds).toEqual([secondRoleId]),
      );
      expect(vi.mocked(api.readMemberRoles).mock.calls[0][3].aborted).toBe(
        true,
      );
      await act(async () => pending.resolve(assignmentPage));
      expect(result.current.assignedRoleIds).toEqual([secondRoleId]);
    },
  );
  it.each(['server', 'adapter', 'login'] as const)(
    'retires late discovery on %s change',
    async (scope) => {
      const api = memberAdapter();
      const replacement = memberAdapter();
      const pending = deferred<ServerMemberPage>();
      const newPage = {
        ...memberPage,
        serverId: scope === 'server' ? otherServerId : serverId,
        members: [],
      };
      vi.mocked(api.listMembers)
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValue(newPage);
      vi.mocked(replacement.listMembers).mockResolvedValue(newPage);
      const { result, rerender } = renderHook(
        ({ server, adapter }) => useRoleManagementMembers(server, adapter),
        { initialProps: { server: serverId, adapter: api } },
      );
      if (scope === 'login')
        act(() =>
          setActiveSession({
            ...session,
            identity: { ...session.identity, sessionId: otherMembershipId },
          }),
        );
      else
        rerender({
          server: scope === 'server' ? otherServerId : serverId,
          adapter: scope === 'adapter' ? replacement : api,
        });
      await waitFor(() => expect(result.current.complete).toBe(true));
      expect(result.current.members).toEqual([]);
      expect(vi.mocked(api.listMembers).mock.calls[0][2].aborted).toBe(true);
      await act(async () => pending.resolve(memberPage));
      expect(result.current.members).toEqual([]);
    },
  );
  it('clears logout state immediately and does not allow stale actions without a session', async () => {
    const api = memberAdapter();
    const { result } = renderHook(() =>
      useMemberRoleAssignments(serverId, membershipId, api),
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(clearActiveSession);
    expect(result.current.assignedRoleIds).toEqual([]);
    expect(result.current.permissionPresentation).toBeUndefined();
    await act(async () => {
      await result.current.assignRole(roleId);
      await result.current.refresh();
    });
    expect(api.assignRole).not.toHaveBeenCalled();
    expect(api.readMemberRoles).toHaveBeenCalledTimes(1);
    act(() => setActiveSession(session));
    await waitFor(() => expect(result.current.complete).toBe(true));
    expect(api.readMemberRoles).toHaveBeenCalledTimes(2);
  });
  it('preserves observations during same-login renewal without another automatic read', async () => {
    const api = memberAdapter();
    const { result } = renderHook(() =>
      useMemberRoleAssignments(serverId, membershipId, api),
    );
    await waitFor(() => expect(result.current.complete).toBe(true));
    act(() => setActiveSession(renewedSession));
    expect(result.current.assignedRoleIds).toEqual([roleId]);
    expect(result.current.complete).toBe(true);
    expect(api.readMemberRoles).toHaveBeenCalledTimes(1);
    await act(async () => result.current.refresh());
    expect(api.readMemberRoles).toHaveBeenCalledTimes(2);
  });
  it('retires mutation and prevents its late acknowledgement/refresh from entering a different selection', async () => {
    const api = memberAdapter();
    const pending = deferred<MemberRoleChangeResult>();
    vi.mocked(api.assignRole).mockReturnValueOnce(pending.promise);
    vi.mocked(api.readMemberRoles)
      .mockResolvedValueOnce(assignmentPage)
      .mockResolvedValueOnce({
        ...assignmentPage,
        membershipId: otherMembershipId,
        assignedRoleIds: [secondRoleId],
      });
    const { result, rerender } = renderHook(
      ({ selected }) => useMemberRoleAssignments(serverId, selected, api),
      { initialProps: { selected: membershipId } },
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));
    let action!: Promise<void>;
    act(() => {
      action = result.current.assignRole(roleId);
    });
    rerender({ selected: otherMembershipId });
    await waitFor(() =>
      expect(result.current.assignedRoleIds).toEqual([secondRoleId]),
    );
    expect(vi.mocked(api.assignRole).mock.calls[0][3].aborted).toBe(true);
    await act(async () => {
      pending.resolve(change);
      await action;
    });
    expect(result.current.lastMutation).toBeUndefined();
    expect(result.current.assignedRoleIds).toEqual([secondRoleId]);
    expect(api.readMemberRoles).toHaveBeenCalledTimes(2);
  });
  it('clears selection and ignores an old response after selecting null', async () => {
    const api = memberAdapter();
    const pending = deferred<MemberRolePage>();
    vi.mocked(api.readMemberRoles).mockReturnValueOnce(pending.promise);
    const { result, rerender } = renderHook(
      ({ selected }: { selected: string | null }) =>
        useMemberRoleAssignments(serverId, selected, api),
      { initialProps: { selected: membershipId as string | null } },
    );
    rerender({ selected: null });
    await act(async () => pending.resolve(assignmentPage));
    expect(result.current).toMatchObject({
      assignedRoleIds: [],
      membershipId: null,
      loading: false,
      loaded: false,
      complete: false,
    });
    expect(api.readMemberRoles).toHaveBeenCalledTimes(1);
  });
  it('aborts selected read and mutation on unmount without issuing reconciliation', async () => {
    const api = memberAdapter();
    const read = deferred<MemberRolePage>();
    const mutation = deferred<MemberRoleChangeResult>();
    vi.mocked(api.readMemberRoles).mockReturnValueOnce(read.promise);
    vi.mocked(api.assignRole).mockReturnValueOnce(mutation.promise);
    const { result, unmount } = renderHook(() =>
      useMemberRoleAssignments(serverId, membershipId, api),
    );
    let action!: Promise<void>;
    act(() => {
      action = result.current.assignRole(roleId);
    });
    unmount();
    expect(vi.mocked(api.readMemberRoles).mock.calls[0][3].aborted).toBe(true);
    expect(vi.mocked(api.assignRole).mock.calls[0][3].aborted).toBe(true);
    await act(async () => {
      read.resolve(assignmentPage);
      mutation.resolve(change);
      await action;
    });
    expect(api.readMemberRoles).toHaveBeenCalledTimes(1);
  });
});
