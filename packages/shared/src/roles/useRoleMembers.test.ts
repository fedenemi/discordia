import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { createGatewayRolesAdapter } from './gatewayRolesAdapter';
import {
  RoleError,
  type RoleMemberPage,
  type RoleMembersAdapter,
} from './roles';
import { useRoleMembers } from './useRoleMembers';
import {
  deferred,
  member,
  otherServerId,
  roleId,
  secondMember,
  secondRoleId,
  secondWireMember,
  serverId,
  session,
  wireMember,
} from './testFixtures';

function adapter(): RoleMembersAdapter {
  return {
    listMembers: vi.fn(async () => ({ members: [member], nextCursor: null })),
  };
}
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.restoreAllMocks();
});

describe('selected role-member state', () => {
  it('leaves null selection unloaded and sends nothing for refresh or load-more', async () => {
    const api = adapter();
    const { result } = renderHook(() => useRoleMembers(serverId, null, api));
    expect(result.current).toMatchObject({
      members: [],
      loaded: false,
      loading: false,
      loadingMore: false,
      stale: false,
      nextCursor: null,
      hasMore: false,
      error: undefined,
    });
    await act(async () => {
      await result.current.refresh();
      await result.current.loadMore();
    });
    expect(api.listMembers).not.toHaveBeenCalled();
  });
  it('does not call an injected adapter without a local session', async () => {
    clearActiveSession();
    const api = adapter();
    const { result } = renderHook(() => useRoleMembers(serverId, roleId, api));
    await waitFor(() =>
      expect(result.current.error?.code).toBe('session_expired'),
    );
    expect(result.current).toMatchObject({
      members: [],
      loaded: false,
      loading: false,
      loadingMore: false,
      stale: false,
      nextCursor: null,
      hasMore: false,
    });
    await act(async () => {
      await result.current.refresh();
      await result.current.loadMore();
    });
    expect(api.listMembers).not.toHaveBeenCalled();
  });
  it('distinguishes initial loading from a successful empty first page', async () => {
    const api = adapter();
    const first = deferred<RoleMemberPage>();
    vi.mocked(api.listMembers).mockReturnValueOnce(first.promise);
    const { result } = renderHook(() => useRoleMembers(serverId, roleId, api));
    expect(result.current).toMatchObject({
      members: [],
      loaded: false,
      loading: true,
      loadingMore: false,
      stale: false,
    });
    expect(api.listMembers).toHaveBeenCalledExactlyOnceWith(
      serverId,
      roleId,
      null,
      expect.any(AbortSignal),
    );
    await act(async () => first.resolve({ members: [], nextCursor: null }));
    expect(result.current).toMatchObject({
      members: [],
      loaded: true,
      loading: false,
      loadingMore: false,
      stale: false,
      hasMore: false,
      error: undefined,
    });
    await act(async () => result.current.loadMore());
    expect(api.listMembers).toHaveBeenCalledTimes(1);
  });
  it('starts a first page when a role is selected and clears data when deselected', async () => {
    const api = adapter();
    const { result, rerender } = renderHook(
      ({ selected }: { selected: string | null }) =>
        useRoleMembers(serverId, selected, api),
      { initialProps: { selected: null as string | null } },
    );
    expect(api.listMembers).not.toHaveBeenCalled();
    rerender({ selected: roleId });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.members).toEqual([member]);
    rerender({ selected: null });
    expect(result.current).toMatchObject({
      members: [],
      loaded: false,
      loading: false,
      loadingMore: false,
      stale: false,
      hasMore: false,
      error: undefined,
    });
    expect(api.listMembers).toHaveBeenCalledTimes(1);
  });
  it('locks synchronous paging, requests one page per action and preserves membership incarnations', async () => {
    const api = adapter();
    const next = deferred<RoleMemberPage>();
    const third = {
      ...member,
      membershipId: '00000000-0000-4000-8000-000000001177',
    };
    vi.mocked(api.listMembers)
      .mockResolvedValueOnce({
        members: [member],
        nextCursor: member.membershipId,
      })
      .mockReturnValueOnce(next.promise)
      .mockResolvedValueOnce({ members: [third], nextCursor: null });
    const { result } = renderHook(() => useRoleMembers(serverId, roleId, api));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.hasMore).toBe(true);
    act(() => {
      void result.current.loadMore();
      void result.current.loadMore();
    });
    expect(api.listMembers).toHaveBeenCalledTimes(2);
    expect(api.listMembers).toHaveBeenLastCalledWith(
      serverId,
      roleId,
      member.membershipId,
      expect.any(AbortSignal),
    );
    expect(result.current).toMatchObject({
      loading: false,
      loadingMore: true,
      loaded: true,
      stale: false,
    });
    await act(async () =>
      next.resolve({
        members: [secondMember],
        nextCursor: secondMember.membershipId,
      }),
    );
    expect(result.current.members).toEqual([member, secondMember]);
    expect(result.current.loadingMore).toBe(false);
    expect(api.listMembers).toHaveBeenCalledTimes(2);
    await act(async () => result.current.loadMore());
    expect(result.current.members).toEqual([member, secondMember, third]);
    expect(result.current.hasMore).toBe(false);
    await act(async () => result.current.loadMore());
    expect(api.listMembers).toHaveBeenCalledTimes(3);
  });
  it('refresh replaces accumulated observations, including a newly empty result', async () => {
    const api = adapter();
    vi.mocked(api.listMembers)
      .mockResolvedValueOnce({
        members: [member],
        nextCursor: member.membershipId,
      })
      .mockResolvedValueOnce({ members: [secondMember], nextCursor: null })
      .mockResolvedValueOnce({ members: [], nextCursor: null });
    const { result } = renderHook(() => useRoleMembers(serverId, roleId, api));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => result.current.loadMore());
    expect(result.current.members).toEqual([member, secondMember]);
    await act(async () => result.current.refresh());
    expect(api.listMembers).toHaveBeenLastCalledWith(
      serverId,
      roleId,
      null,
      expect.any(AbortSignal),
    );
    expect(result.current).toMatchObject({
      members: [],
      loaded: true,
      stale: false,
      error: undefined,
      hasMore: false,
    });
  });
  it('ignores load-more while the first page is pending', async () => {
    const api = adapter();
    const first = deferred<RoleMemberPage>();
    vi.mocked(api.listMembers).mockReturnValueOnce(first.promise);
    const { result } = renderHook(() => useRoleMembers(serverId, roleId, api));
    await act(async () => result.current.loadMore());
    expect(api.listMembers).toHaveBeenCalledTimes(1);
    await act(async () => first.resolve({ members: [], nextCursor: null }));
  });
  it.each(
    ['initial', 'continuation'].flatMap((stage) =>
      ['success', 'failure'].map((completion) => [stage, completion]),
    ),
  )(
    'refresh supersedes pending %s and late %s cannot replace current data',
    async (stage, completion) => {
      const api = adapter();
      const old = deferred<RoleMemberPage>();
      if (stage === 'continuation')
        vi.mocked(api.listMembers).mockResolvedValueOnce({
          members: [member],
          nextCursor: member.membershipId,
        });
      vi.mocked(api.listMembers)
        .mockReturnValueOnce(old.promise)
        .mockResolvedValue({ members: [secondMember], nextCursor: null });
      const { result } = renderHook(() =>
        useRoleMembers(serverId, roleId, api),
      );
      if (stage === 'continuation') {
        await waitFor(() => expect(result.current.loaded).toBe(true));
        act(() => {
          void result.current.loadMore();
        });
      }
      const oldCall = stage === 'initial' ? 0 : 1;
      await act(async () => result.current.refresh());
      expect(vi.mocked(api.listMembers).mock.calls[oldCall][3].aborted).toBe(
        true,
      );
      await act(async () => {
        if (completion === 'success')
          old.resolve({ members: [member], nextCursor: member.membershipId });
        else old.reject(new RoleError('forbidden'));
      });
      expect(result.current).toMatchObject({
        members: [secondMember],
        loaded: true,
        loading: false,
        loadingMore: false,
        stale: false,
        nextCursor: null,
      });
    },
  );
});

describe('failure, stale observations and explicit recovery', () => {
  it('presents a safe unloaded failure until explicit refresh', async () => {
    const api = adapter();
    vi.mocked(api.listMembers).mockRejectedValueOnce(
      new Error('private credentials'),
    );
    const { result } = renderHook(() => useRoleMembers(serverId, roleId, api));
    await waitFor(() => expect(result.current.error).toBeDefined());
    expect(result.current.error?.message).not.toContain('private credentials');
    expect(result.current).toMatchObject({
      members: [],
      loaded: false,
      loading: false,
      stale: false,
    });
    expect(api.listMembers).toHaveBeenCalledTimes(1);
    await act(async () => result.current.refresh());
    expect(result.current).toMatchObject({
      members: [member],
      loaded: true,
      stale: false,
      error: undefined,
    });
  });
  it.each([
    'network_error',
    'service_unavailable',
    'unexpected_response',
  ] as const)(
    'retains previously authorized rows after %s on refresh and clears stale on successful retry',
    async (code) => {
      const api = adapter();
      const { result } = renderHook(() =>
        useRoleMembers(serverId, roleId, api),
      );
      await waitFor(() => expect(result.current.loaded).toBe(true));
      vi.mocked(api.listMembers)
        .mockRejectedValueOnce(new RoleError(code))
        .mockResolvedValueOnce({ members: [], nextCursor: null });
      await act(async () => result.current.refresh());
      expect(result.current).toMatchObject({
        members: [member],
        loaded: true,
        loading: false,
        stale: true,
        error: { code },
      });
      expect(api.listMembers).toHaveBeenCalledTimes(2);
      await act(async () => result.current.refresh());
      expect(result.current).toMatchObject({
        members: [],
        loaded: true,
        stale: false,
        error: undefined,
      });
    },
  );
  it('retains successful empty observations as stale after a recoverable refresh failure', async () => {
    const api = adapter();
    vi.mocked(api.listMembers)
      .mockResolvedValueOnce({ members: [], nextCursor: null })
      .mockRejectedValueOnce(new RoleError('network_error'));
    const { result } = renderHook(() => useRoleMembers(serverId, roleId, api));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => result.current.refresh());
    expect(result.current).toMatchObject({
      members: [],
      loaded: true,
      stale: true,
      error: { code: 'network_error' },
    });
  });
  it.each([
    'network_error',
    'service_unavailable',
    'unexpected_response',
  ] as const)(
    'retains bounded continuation after %s and retries that page only on explicit action',
    async (code) => {
      const api = adapter();
      vi.mocked(api.listMembers)
        .mockResolvedValueOnce({
          members: [member],
          nextCursor: member.membershipId,
        })
        .mockRejectedValueOnce(new RoleError(code))
        .mockResolvedValueOnce({ members: [secondMember], nextCursor: null });
      const { result } = renderHook(() =>
        useRoleMembers(serverId, roleId, api),
      );
      await waitFor(() => expect(result.current.loaded).toBe(true));
      await act(async () => result.current.loadMore());
      expect(result.current).toMatchObject({
        members: [member],
        loaded: true,
        loadingMore: false,
        stale: true,
        nextCursor: member.membershipId,
        hasMore: true,
        error: { code },
      });
      expect(api.listMembers).toHaveBeenCalledTimes(2);
      await act(async () => result.current.loadMore());
      expect(api.listMembers).toHaveBeenLastCalledWith(
        serverId,
        roleId,
        member.membershipId,
        expect.any(AbortSignal),
      );
      expect(result.current).toMatchObject({
        members: [member, secondMember],
        stale: false,
        error: undefined,
        hasMore: false,
      });
    },
  );
  it('disables invalid continuation until an explicit first-page refresh succeeds', async () => {
    const api = adapter();
    vi.mocked(api.listMembers)
      .mockResolvedValueOnce({
        members: [member],
        nextCursor: member.membershipId,
      })
      .mockRejectedValueOnce(new RoleError('invalid_cursor'))
      .mockResolvedValueOnce({ members: [secondMember], nextCursor: null });
    const { result } = renderHook(() => useRoleMembers(serverId, roleId, api));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => result.current.loadMore());
    expect(result.current).toMatchObject({
      members: [member],
      loaded: true,
      stale: true,
      nextCursor: null,
      hasMore: false,
      error: { code: 'invalid_cursor' },
    });
    await act(async () => result.current.loadMore());
    expect(api.listMembers).toHaveBeenCalledTimes(2);
    await act(async () => result.current.refresh());
    expect(api.listMembers).toHaveBeenLastCalledWith(
      serverId,
      roleId,
      null,
      expect.any(AbortSignal),
    );
    expect(result.current).toMatchObject({
      members: [secondMember],
      stale: false,
      error: undefined,
    });
  });
  it.each(
    (['refresh', 'continuation'] as const).flatMap((operation) =>
      (['session_expired', 'forbidden', 'unavailable'] as const).map(
        (code) => [operation, code] as const,
      ),
    ),
  )(
    'clears observations after %s loses authority/resource/session: %s',
    async (operation, code) => {
      const api = adapter();
      vi.mocked(api.listMembers)
        .mockResolvedValueOnce({
          members: [member],
          nextCursor: member.membershipId,
        })
        .mockRejectedValueOnce(new RoleError(code));
      const { result } = renderHook(() =>
        useRoleMembers(serverId, roleId, api),
      );
      await waitFor(() => expect(result.current.loaded).toBe(true));
      await act(async () =>
        operation === 'refresh'
          ? result.current.refresh()
          : result.current.loadMore(),
      );
      expect(result.current).toMatchObject({
        members: [],
        loaded: false,
        loading: false,
        loadingMore: false,
        stale: false,
        nextCursor: null,
        hasMore: false,
        error: { code },
      });
      await act(async () => result.current.loadMore());
      expect(api.listMembers).toHaveBeenCalledTimes(2);
    },
  );
});

describe('scope and session retirement', () => {
  it.each(
    [
      'role',
      'deselect',
      'server',
      'adapter',
      'session',
      'user',
      'logout',
    ].flatMap((change) =>
      ['success', 'failure'].map((completion) => [change, completion]),
    ),
  )(
    'retires %s scope and ignores late %s without unlocking its replacement',
    async (change, completion) => {
      const api = adapter();
      const nextApi = adapter();
      const old = deferred<RoleMemberPage>();
      const current = deferred<RoleMemberPage>();
      vi.mocked(api.listMembers)
        .mockResolvedValueOnce({
          members: [member],
          nextCursor: member.membershipId,
        })
        .mockReturnValueOnce(old.promise)
        .mockReturnValue(current.promise);
      vi.mocked(nextApi.listMembers).mockReturnValue(current.promise);
      const { result, rerender } = renderHook(
        ({
          server,
          selected,
          source,
        }: {
          server: string;
          selected: string | null;
          source: RoleMembersAdapter;
        }) => useRoleMembers(server, selected, source),
        {
          initialProps: {
            server: serverId,
            selected: roleId as string | null,
            source: api,
          },
        },
      );
      await waitFor(() => expect(result.current.loaded).toBe(true));
      act(() => {
        void result.current.loadMore();
      });
      act(() => {
        if (change === 'role')
          rerender({ server: serverId, selected: secondRoleId, source: api });
        else if (change === 'deselect')
          rerender({ server: serverId, selected: null, source: api });
        else if (change === 'server')
          rerender({ server: otherServerId, selected: roleId, source: api });
        else if (change === 'adapter')
          rerender({ server: serverId, selected: roleId, source: nextApi });
        else if (change === 'logout') clearActiveSession();
        else
          setActiveSession({
            ...session,
            identity: {
              ...session.identity,
              ...(change === 'session'
                ? { sessionId: 'replacement' }
                : { userId: 'replacement' }),
            },
          });
      });
      expect(result.current.members).toEqual([]);
      expect(result.current.loaded).toBe(false);
      expect(vi.mocked(api.listMembers).mock.calls[1][3].aborted).toBe(true);
      await act(async () => {
        if (completion === 'success')
          old.resolve({ members: [member], nextCursor: member.membershipId });
        else old.reject(new RoleError('forbidden'));
      });
      expect(result.current.members).toEqual([]);
      if (change === 'logout' || change === 'deselect') {
        expect(result.current.loading).toBe(false);
        return;
      }
      expect(result.current.loading).toBe(true);
      expect(result.current.error).toBeUndefined();
      await act(async () => result.current.loadMore());
      expect(
        vi.mocked(api.listMembers).mock.calls.length +
          vi.mocked(nextApi.listMembers).mock.calls.length,
      ).toBe(3);
      await act(async () =>
        current.resolve({ members: [secondMember], nextCursor: null }),
      );
      expect(result.current).toMatchObject({
        members: [secondMember],
        loaded: true,
        loading: false,
        error: undefined,
      });
    },
  );
  it.each(['initial', 'continuation'])(
    'aborts %s on unmount and safely ignores late rejection',
    async (stage) => {
      const api = adapter();
      const late = deferred<RoleMemberPage>();
      if (stage === 'continuation')
        vi.mocked(api.listMembers).mockResolvedValueOnce({
          members: [member],
          nextCursor: member.membershipId,
        });
      vi.mocked(api.listMembers).mockReturnValueOnce(late.promise);
      const { result, unmount } = renderHook(() =>
        useRoleMembers(serverId, roleId, api),
      );
      if (stage === 'continuation') {
        await waitFor(() => expect(result.current.loaded).toBe(true));
        act(() => {
          void result.current.loadMore();
        });
      }
      unmount();
      expect(vi.mocked(api.listMembers).mock.calls.at(-1)?.[3].aborted).toBe(
        true,
      );
      await act(async () => late.reject(new RoleError('unavailable')));
    },
  );
  it('preserves observations and active continuation on token renewal and uses the new bearer for refresh', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const body = deferred<Response>();
    fetcher
      .mockResolvedValueOnce(
        Response.json({
          members: [wireMember],
          next_cursor: member.membershipId,
        }),
      )
      .mockReturnValueOnce(body.promise)
      .mockResolvedValueOnce(Response.json({ members: [], next_cursor: null }));
    const api = createGatewayRolesAdapter({
      apiBaseUrl: 'https://gateway.test',
      fetch: fetcher,
    });
    const { result } = renderHook(() => useRoleMembers(serverId, roleId, api));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => {
      void result.current.loadMore();
      setActiveSession({ ...session, accessToken: 'renewed' });
    });
    expect(result.current.members).toEqual([member]);
    expect(result.current.loadingMore).toBe(true);
    expect(fetcher.mock.calls[1][1]?.signal?.aborted).toBe(false);
    await act(async () =>
      body.resolve(
        Response.json({ members: [secondWireMember], next_cursor: null }),
      ),
    );
    expect(result.current.members).toEqual([member, secondMember]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await act(async () => result.current.refresh());
    expect(
      new Headers(fetcher.mock.calls[2][1]?.headers).get('Authorization'),
    ).toBe('Bearer renewed');
    expect(result.current.members).toEqual([]);
  });
});
