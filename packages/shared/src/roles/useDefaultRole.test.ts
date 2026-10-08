import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { useDefaultRole } from '../index';
import {
  RoleError,
  type RolePage,
  type RolesAdapter,
  type ServerRole,
} from './roles';
import {
  deferred,
  defaultRole,
  otherServerId,
  role,
  secondRole,
  selectedDefault,
  serverId,
  session,
} from './testFixtures';

function adapter(): RolesAdapter {
  return {
    list: vi.fn(async () => ({ roles: [role], nextCursor: null })),
    create: vi.fn(async () => role),
    selectDefault: vi.fn(async () => selectedDefault),
    delete: vi.fn(async () => {}),
    replacePermissions: vi.fn(async () => role),
  };
}
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});
describe('shared default-role setting', () => {
  function settingAdapter() {
    const api = adapter();
    vi.mocked(api.list).mockResolvedValue({
      roles: [defaultRole, secondRole],
      nextCursor: null,
    });
    return api;
  }
  it('loads candidates and confirms only the authoritative marker without preselecting a draft', async () => {
    const api = settingAdapter();
    const first = deferred<RolePage>();
    vi.mocked(api.list).mockReturnValueOnce(first.promise);
    const { result } = renderHook(() => useDefaultRole(serverId, api));
    expect(result.current.loading).toBe(true);
    expect(result.current.defaultStatus).toBe('unresolved');
    expect(result.current.defaultRole).toBeUndefined();
    expect(result.current.selectedRoleId).toBeNull();
    await act(async () =>
      first.resolve({ roles: [defaultRole, secondRole], nextCursor: null }),
    );
    expect(result.current.roles).toEqual([defaultRole, secondRole]);
    expect(result.current.defaultStatus).toBe('confirmed');
    expect(result.current.defaultRole).toEqual(defaultRole);
    expect(result.current.loaded).toBe(true);
    expect(api.list).toHaveBeenCalledExactlyOnceWith(
      serverId,
      null,
      expect.any(AbortSignal),
    );
  });
  it('leaves a partial catalog unresolved and discovers the default by one explicit continuation', async () => {
    const api = settingAdapter();
    const next = deferred<RolePage>();
    vi.mocked(api.list)
      .mockResolvedValueOnce({ roles: [role], nextCursor: role.id })
      .mockReturnValueOnce(next.promise);
    const { result } = renderHook(() => useDefaultRole(serverId, api));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.defaultStatus).toBe('unresolved');
    expect(result.current.defaultRole).toBeUndefined();
    expect(result.current.hasMore).toBe(true);
    expect(api.list).toHaveBeenCalledTimes(1);
    act(() => {
      void result.current.loadMore();
      void result.current.loadMore();
    });
    expect(result.current.loadingMore).toBe(true);
    expect(api.list).toHaveBeenCalledTimes(2);
    await act(async () =>
      next.resolve({ roles: [selectedDefault], nextCursor: null }),
    );
    expect(result.current.defaultRole).toEqual(selectedDefault);
    expect(result.current.defaultStatus).toBe('confirmed');
    expect(result.current.hasMore).toBe(false);
  });
  it.each([null, 'bad', '88888888-8888-4888-8888-888888888888'])(
    'validates loaded selection %j without dispatch',
    async (id) => {
      const api = settingAdapter();
      const { result } = renderHook(() => useDefaultRole(serverId, api));
      await waitFor(() => expect(result.current.loaded).toBe(true));
      act(() => result.current.setSelectedRoleId(id));
      await act(async () => result.current.submit());
      expect(result.current.selectionError).toEqual(expect.any(String));
      expect(result.current.selectionError).not.toMatch(/nombre|private/i);
      expect(api.selectDefault).not.toHaveBeenCalled();
    },
  );
  it('does not submit a same-ID role from another server', async () => {
    const api = settingAdapter();
    vi.mocked(api.list).mockResolvedValue({
      roles: [{ ...secondRole, serverId: otherServerId }],
      nextCursor: null,
    });
    const { result } = renderHook(() => useDefaultRole(serverId, api));
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.setSelectedRoleId(secondRole.id));
    await act(async () => result.current.submit());
    expect(api.selectDefault).not.toHaveBeenCalled();
  });
  it('locks same-turn submission, keeps the submitted input, and reconciles first-page after success', async () => {
    const api = settingAdapter();
    const command = deferred<ServerRole>();
    const refreshed = deferred<RolePage>();
    vi.mocked(api.selectDefault).mockReturnValueOnce(command.promise);
    vi.mocked(api.list)
      .mockResolvedValueOnce({
        roles: [defaultRole, secondRole],
        nextCursor: secondRole.id,
      })
      .mockReturnValueOnce(refreshed.promise);
    const { result } = renderHook(() => useDefaultRole(serverId, api));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => result.current.setSelectedRoleId(secondRole.id));
    act(() => {
      void result.current.submit();
      void result.current.submit();
    });
    expect(result.current.busy).toBe(true);
    expect(api.selectDefault).toHaveBeenCalledExactlyOnceWith(
      serverId,
      { roleId: secondRole.id },
      expect.any(AbortSignal),
    );
    act(() => result.current.setSelectedRoleId(role.id));
    await act(async () => command.resolve(selectedDefault));
    expect(result.current.selectedDefault).toEqual(selectedDefault);
    expect(api.list).toHaveBeenNthCalledWith(
      2,
      serverId,
      null,
      expect.any(AbortSignal),
    );
    await act(async () =>
      refreshed.resolve({ roles: [role, selectedDefault], nextCursor: null }),
    );
    expect(result.current.defaultRole).toEqual(selectedDefault);
    expect(result.current.roles).toEqual([role, selectedDefault]);
    expect(result.current.error).toBeUndefined();
    expect(api.selectDefault).toHaveBeenCalledTimes(1);
  });
  it('submits the current default as a freshly authorized same-role selection', async () => {
    const api = settingAdapter();
    vi.mocked(api.selectDefault).mockResolvedValueOnce(defaultRole);
    const { result } = renderHook(() => useDefaultRole(serverId, api));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => result.current.setSelectedRoleId(defaultRole.id));
    await act(async () => result.current.submit());
    expect(api.selectDefault).toHaveBeenCalledExactlyOnceWith(
      serverId,
      { roleId: defaultRole.id },
      expect.any(AbortSignal),
    );
    expect(result.current.selectedDefault).toEqual(defaultRole);
  });
  it('aborts an old continuation so late markers cannot restore the former default', async () => {
    const api = settingAdapter();
    const old = deferred<RolePage>();
    vi.mocked(api.list)
      .mockResolvedValueOnce({
        roles: [defaultRole, secondRole],
        nextCursor: secondRole.id,
      })
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({
        roles: [role, selectedDefault],
        nextCursor: null,
      });
    const { result } = renderHook(() => useDefaultRole(serverId, api));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => {
      void result.current.loadMore();
    });
    act(() => result.current.setSelectedRoleId(secondRole.id));
    await act(async () => result.current.submit());
    expect(vi.mocked(api.list).mock.calls[1][2].aborted).toBe(true);
    await act(async () =>
      old.resolve({ roles: [defaultRole], nextCursor: null }),
    );
    expect(result.current.defaultRole).toEqual(selectedDefault);
    expect(result.current.roles).toEqual([role, selectedDefault]);
    expect(api.list).toHaveBeenCalledTimes(3);
  });
  it('keeps confirmed mutation success distinct from a failed reconciliation and retries only the read', async () => {
    const api = settingAdapter();
    vi.mocked(api.list)
      .mockResolvedValueOnce({
        roles: [defaultRole, secondRole],
        nextCursor: null,
      })
      .mockRejectedValueOnce(new RoleError('network_error'))
      .mockResolvedValueOnce({
        roles: [role, selectedDefault],
        nextCursor: null,
      });
    const { result } = renderHook(() => useDefaultRole(serverId, api));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => result.current.setSelectedRoleId(secondRole.id));
    await act(async () => result.current.submit());
    expect(result.current.selectedDefault).toEqual(selectedDefault);
    expect(result.current.error).toBeUndefined();
    expect(result.current.uncertain).toBe(false);
    expect(result.current.refreshError?.code).toBe('network_error');
    await act(async () => result.current.refresh());
    expect(result.current.refreshError).toBeUndefined();
    expect(result.current.defaultRole).toEqual(selectedDefault);
    expect(api.selectDefault).toHaveBeenCalledTimes(1);
  });
  it('invalidates a selected candidate removed by first-page refresh', async () => {
    const api = settingAdapter();
    const { result } = renderHook(() => useDefaultRole(serverId, api));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => result.current.setSelectedRoleId(secondRole.id));
    vi.mocked(api.list).mockResolvedValueOnce({
      roles: [defaultRole],
      nextCursor: null,
    });
    await act(async () => result.current.refresh());
    await act(async () => result.current.submit());
    expect(result.current.selectionError).toEqual(expect.any(String));
    expect(api.selectDefault).not.toHaveBeenCalled();
  });
  it('reconciles conflicting independently-read markers instead of choosing one', async () => {
    const api = settingAdapter();
    const restarted = deferred<RolePage>();
    vi.mocked(api.list)
      .mockResolvedValueOnce({
        roles: [defaultRole],
        nextCursor: defaultRole.id,
      })
      .mockResolvedValueOnce({ roles: [selectedDefault], nextCursor: null })
      .mockReturnValueOnce(restarted.promise);
    const { result } = renderHook(() => useDefaultRole(serverId, api));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => {
      void result.current.loadMore();
    });
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(3));
    expect(result.current.defaultStatus).toBe('unresolved');
    expect(result.current.defaultRole).toBeUndefined();
    expect(api.list).toHaveBeenNthCalledWith(
      3,
      serverId,
      null,
      expect.any(AbortSignal),
    );
    await act(async () =>
      restarted.resolve({ roles: [role, selectedDefault], nextCursor: null }),
    );
    expect(result.current.defaultRole).toEqual(selectedDefault);
    expect(api.selectDefault).not.toHaveBeenCalled();
  });
  it.each(['default_selection_uncertain', 'raw'] as const)(
    'requires explicit reconciliation after %s without automatic PUT or GET',
    async (failure) => {
      const api = settingAdapter();
      vi.mocked(api.selectDefault).mockRejectedValueOnce(
        failure === 'raw'
          ? new Error('private credentials')
          : new RoleError(failure),
      );
      const { result } = renderHook(() => useDefaultRole(serverId, api));
      await waitFor(() => expect(result.current.loaded).toBe(true));
      act(() => result.current.setSelectedRoleId(secondRole.id));
      await act(async () => result.current.submit());
      expect(result.current.uncertain).toBe(true);
      expect(result.current.error?.code).toBe('default_selection_uncertain');
      expect(result.current.error?.message).not.toContain(
        'private credentials',
      );
      expect(result.current.selectedDefault).toBeUndefined();
      await act(async () => result.current.submit());
      expect(api.selectDefault).toHaveBeenCalledTimes(1);
      expect(api.list).toHaveBeenCalledTimes(1);
      vi.mocked(api.list).mockRejectedValueOnce(new RoleError('network_error'));
      await act(async () => result.current.refresh());
      expect(result.current.uncertain).toBe(true);
      vi.mocked(api.list).mockResolvedValueOnce({
        roles: [role],
        nextCursor: role.id,
      });
      await act(async () => result.current.refresh());
      expect(result.current.uncertain).toBe(true);
      expect(result.current.defaultStatus).toBe('unresolved');
      await act(async () => result.current.submit());
      expect(api.selectDefault).toHaveBeenCalledTimes(1);
      vi.mocked(api.list).mockResolvedValueOnce({
        roles: [selectedDefault],
        nextCursor: null,
      });
      await act(async () => result.current.loadMore());
      expect(result.current.uncertain).toBe(false);
      expect(result.current.selectedDefault).toBeUndefined();
      expect(result.current.defaultRole).toEqual(selectedDefault);
      expect(api.selectDefault).toHaveBeenCalledTimes(1);
      act(() => result.current.setSelectedRoleId(secondRole.id));
      await act(async () => result.current.submit());
      expect(api.selectDefault).toHaveBeenCalledTimes(2);
    },
  );
  it.each([
    'forbidden',
    'invalid_selection',
    'service_unavailable',
    'unavailable',
    'session_expired',
  ] as const)(
    'exposes authoritative denial %s with safe separate feedback and no replay',
    async (code) => {
      const api = settingAdapter();
      vi.mocked(api.selectDefault).mockRejectedValueOnce(new RoleError(code));
      const { result } = renderHook(() => useDefaultRole(serverId, api));
      await waitFor(() => expect(result.current.loaded).toBe(true));
      // Candidate grants and position are metadata, never a local permission calculation.
      act(() => result.current.setSelectedRoleId(secondRole.id));
      await act(async () => result.current.submit());
      expect(result.current.error?.code).toBe(code);
      expect(result.current.uncertain).toBe(false);
      expect(result.current.refreshError).toBeUndefined();
      expect(result.current.selectedDefault).toBeUndefined();
      expect(api.selectDefault).toHaveBeenCalledTimes(1);
      expect(api.list).toHaveBeenCalledTimes(1);
    },
  );
  it('does not load or submit without an active local session', async () => {
    clearActiveSession();
    const api = settingAdapter();
    const { result } = renderHook(() => useDefaultRole(serverId, api));
    await waitFor(() =>
      expect(result.current.catalogError?.code).toBe('session_expired'),
    );
    act(() => result.current.setSelectedRoleId(secondRole.id));
    await act(async () => result.current.submit());
    expect(api.list).not.toHaveBeenCalled();
    expect(api.selectDefault).not.toHaveBeenCalled();
  });
  it.each(
    ['server', 'adapter', 'login', 'user', 'logout'].flatMap((change) => [
      [change, 'success'],
      [change, 'failure'],
    ]),
  )(
    'retires pending selection on %s and ignores late %s',
    async (change, completion) => {
      const api = settingAdapter();
      const nextApi = settingAdapter();
      const old = deferred<ServerRole>();
      const current = deferred<ServerRole>();
      vi.mocked(api.selectDefault)
        .mockReturnValueOnce(old.promise)
        .mockReturnValue(current.promise);
      vi.mocked(nextApi.selectDefault).mockReturnValue(current.promise);
      if (change === 'server')
        vi.mocked(nextApi.list).mockResolvedValue({
          roles: [{ ...secondRole, serverId: otherServerId }],
          nextCursor: null,
        });
      const { result, rerender } = renderHook(
        ({ scope, source }) => useDefaultRole(scope, source),
        { initialProps: { scope: serverId, source: api } },
      );
      await waitFor(() => expect(result.current.loaded).toBe(true));
      act(() => result.current.setSelectedRoleId(secondRole.id));
      act(() => {
        void result.current.submit();
      });
      act(() => {
        if (change === 'server' || change === 'adapter')
          rerender({
            scope: change === 'server' ? otherServerId : serverId,
            source: nextApi,
          });
        else if (change === 'logout') clearActiveSession();
        else
          setActiveSession({
            ...session,
            identity: {
              ...session.identity,
              ...(change === 'login'
                ? { sessionId: 'new' }
                : { userId: 'new' }),
            },
          });
      });
      expect(vi.mocked(api.selectDefault).mock.calls[0][2].aborted).toBe(true);
      expect(result.current.selectedRoleId).toBeNull();
      expect(result.current.selectedDefault).toBeUndefined();
      if (change === 'logout') act(() => setActiveSession(session));
      await waitFor(() => expect(result.current.loaded).toBe(true));
      act(() => result.current.setSelectedRoleId(secondRole.id));
      act(() => {
        void result.current.submit();
      });
      await act(async () => {
        if (completion === 'success') old.resolve(selectedDefault);
        else old.reject(new RoleError('default_selection_uncertain'));
      });
      expect(result.current.selectedDefault).toBeUndefined();
      expect(result.current.uncertain).toBe(false);
      expect(result.current.busy).toBe(true);
      expect(result.current.error).toBeUndefined();
      act(() => {
        void result.current.submit();
      });
      expect(
        vi.mocked(api.selectDefault).mock.calls.length +
          vi.mocked(nextApi.selectDefault).mock.calls.length,
      ).toBe(2);
      const newDefault = {
        ...selectedDefault,
        ...(change === 'server' ? { serverId: otherServerId } : {}),
      };
      await act(async () => current.resolve(newDefault));
      expect(result.current.selectedDefault).toEqual(newDefault);
    },
  );
  it('aborts both pending catalog and selection on unmount', async () => {
    const api = settingAdapter();
    const oldRead = deferred<RolePage>();
    const command = deferred<ServerRole>();
    vi.mocked(api.list)
      .mockResolvedValueOnce({
        roles: [defaultRole, secondRole],
        nextCursor: secondRole.id,
      })
      .mockReturnValueOnce(oldRead.promise);
    vi.mocked(api.selectDefault).mockReturnValueOnce(command.promise);
    const { result, unmount } = renderHook(() => useDefaultRole(serverId, api));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => {
      void result.current.loadMore();
    });
    act(() => result.current.setSelectedRoleId(secondRole.id));
    act(() => {
      void result.current.submit();
    });
    unmount();
    expect(vi.mocked(api.list).mock.calls[1][2].aborted).toBe(true);
    expect(vi.mocked(api.selectDefault).mock.calls[0][2].aborted).toBe(true);
    await act(async () => {
      oldRead.resolve({ roles: [defaultRole], nextCursor: null });
      command.resolve(selectedDefault);
    });
    expect(api.list).toHaveBeenCalledTimes(2);
  });
  it('keeps selection and pending command through same-session token renewal', async () => {
    const api = settingAdapter();
    const command = deferred<ServerRole>();
    vi.mocked(api.selectDefault).mockReturnValueOnce(command.promise);
    const { result } = renderHook(() => useDefaultRole(serverId, api));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => result.current.setSelectedRoleId(secondRole.id));
    act(() => {
      void result.current.submit();
    });
    act(() =>
      setActiveSession({ ...session, accessToken: 'renewed-test-token' }),
    );
    expect(result.current.selectedRoleId).toBe(secondRole.id);
    expect(result.current.busy).toBe(true);
    expect(vi.mocked(api.selectDefault).mock.calls[0][2].aborted).toBe(false);
    vi.mocked(api.list).mockResolvedValueOnce({
      roles: [role, selectedDefault],
      nextCursor: null,
    });
    await act(async () => command.resolve(selectedDefault));
    expect(result.current.selectedDefault).toEqual(selectedDefault);
    expect(result.current.defaultRole).toEqual(selectedDefault);
    expect(api.selectDefault).toHaveBeenCalledTimes(1);
  });
});

describe('default setting read isolation', () => {
  it.each(['server', 'adapter', 'login', 'logout'])(
    'aborts the retired first-page read on %s replacement',
    async (change) => {
      const api = adapter();
      const nextApi = adapter();
      const retired = deferred<RolePage>();
      vi.mocked(api.list).mockReturnValueOnce(retired.promise);
      vi.mocked(nextApi.list).mockResolvedValue({
        roles: [],
        nextCursor: null,
      });
      const { result, rerender } = renderHook(
        ({ scope, source }) => useDefaultRole(scope, source),
        { initialProps: { scope: serverId, source: api } },
      );
      act(() => {
        if (change === 'server' || change === 'adapter')
          rerender({
            scope: change === 'server' ? otherServerId : serverId,
            source: nextApi,
          });
        else if (change === 'logout') clearActiveSession();
        else
          setActiveSession({
            ...session,
            identity: { ...session.identity, sessionId: 'replacement' },
          });
      });
      expect(vi.mocked(api.list).mock.calls[0][2].aborted).toBe(true);
      await act(async () =>
        retired.resolve({ roles: [defaultRole], nextCursor: null }),
      );
      expect(result.current.defaultRole).toBeUndefined();
      expect(result.current.roles).not.toContainEqual(defaultRole);
    },
  );
  it('does not fabricate a no-default result from an empty complete read', async () => {
    const api = adapter();
    vi.mocked(api.list).mockResolvedValue({ roles: [], nextCursor: null });
    const { result } = renderHook(() => useDefaultRole(serverId, api));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.defaultStatus).toBe('unresolved');
    expect(result.current.defaultRole).toBeUndefined();
    expect(result.current.hasMore).toBe(false);
    expect(api.list).toHaveBeenCalledTimes(1);
  });
  it('ignores a late reconciliation failure after adapter replacement', async () => {
    const api = adapter();
    const nextApi = adapter();
    const refresh = deferred<RolePage>();
    vi.mocked(api.list)
      .mockResolvedValueOnce({
        roles: [defaultRole, secondRole],
        nextCursor: null,
      })
      .mockReturnValueOnce(refresh.promise);
    const { result, rerender } = renderHook(
      ({ source }) => useDefaultRole(serverId, source),
      { initialProps: { source: api } },
    );
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => result.current.setSelectedRoleId(secondRole.id));
    act(() => {
      void result.current.submit();
    });
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    act(() => rerender({ source: nextApi }));
    await act(async () => refresh.reject(new RoleError('network_error')));
    expect(vi.mocked(api.list).mock.calls[1][2].aborted).toBe(true);
    expect(result.current.refreshError).toBeUndefined();
    expect(result.current.selectedDefault).toBeUndefined();
    expect(result.current.uncertain).toBe(false);
  });
});

describe('uncertain selection read ordering', () => {
  it('does not treat a pre-mutation page as explicit reconciliation after uncertainty', async () => {
    const api = adapter();
    const oldPage = deferred<RolePage>();
    vi.mocked(api.list)
      .mockResolvedValueOnce({
        roles: [defaultRole, secondRole],
        nextCursor: secondRole.id,
      })
      .mockReturnValueOnce(oldPage.promise);
    vi.mocked(api.selectDefault).mockRejectedValueOnce(
      new RoleError('default_selection_uncertain'),
    );
    const { result } = renderHook(() => useDefaultRole(serverId, api));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => {
      void result.current.loadMore();
    });
    act(() => result.current.setSelectedRoleId(secondRole.id));
    await act(async () => result.current.submit());
    await act(async () =>
      oldPage.resolve({ roles: [selectedDefault], nextCursor: null }),
    );
    expect(result.current.uncertain).toBe(true);
    await act(async () => result.current.submit());
    expect(api.selectDefault).toHaveBeenCalledTimes(1);
    expect(api.list).toHaveBeenCalledTimes(2);
    vi.mocked(api.list).mockResolvedValueOnce({
      roles: [role, selectedDefault],
      nextCursor: null,
    });
    await act(async () => result.current.refresh());
    expect(result.current.uncertain).toBe(false);
    expect(result.current.defaultRole).toEqual(selectedDefault);
    expect(api.selectDefault).toHaveBeenCalledTimes(1);
  });
});

describe('default selection retiring pending catalog work', () => {
  it.each(
    (['continuation', 'refresh'] as const).flatMap((read) =>
      (['forbidden', 'default_selection_uncertain'] as const).map((code) => ({
        read,
        code,
      })),
    ),
  )(
    'settles a retired $read after $code and preserves deliberate recovery',
    async ({ read, code }) => {
      const api = adapter();
      const retired = deferred<RolePage>();
      const command = deferred<ServerRole>();
      vi.mocked(api.list)
        .mockResolvedValueOnce({
          roles: [defaultRole, secondRole],
          nextCursor: secondRole.id,
        })
        .mockReturnValueOnce(retired.promise);
      vi.mocked(api.selectDefault).mockReturnValueOnce(command.promise);
      const { result } = renderHook(() => useDefaultRole(serverId, api));
      await waitFor(() => expect(result.current.loaded).toBe(true));
      act(() => result.current.setSelectedRoleId(secondRole.id));
      act(() => {
        if (read === 'continuation') void result.current.loadMore();
        else void result.current.refresh();
      });
      expect(result.current.loading).toBe(read === 'refresh');
      expect(result.current.loadingMore).toBe(read === 'continuation');
      expect(api.list).toHaveBeenCalledTimes(2);
      act(() => {
        void result.current.submit();
      });
      expect(result.current.busy).toBe(true);
      expect(vi.mocked(api.list).mock.calls[1][2].aborted).toBe(true);
      await act(async () => command.reject(new RoleError(code)));
      expect(result.current.busy).toBe(false);
      expect(result.current.loading).toBe(false);
      expect(result.current.loadingMore).toBe(false);
      expect(result.current.error?.code).toBe(code);
      expect(result.current.uncertain).toBe(
        code === 'default_selection_uncertain',
      );
      expect(result.current.roles).toEqual([defaultRole, secondRole]);
      expect(result.current.selectedDefault).toBeUndefined();
      expect(result.current.refreshError).toBeUndefined();
      const settled = {
        roles: result.current.roles,
        defaultRole: result.current.defaultRole,
        defaultStatus: result.current.defaultStatus,
        nextCursor: result.current.nextCursor,
        error: result.current.error,
        uncertain: result.current.uncertain,
        busy: false,
        loading: false,
        loadingMore: false,
      };
      await act(async () =>
        retired.resolve({ roles: [selectedDefault], nextCursor: null }),
      );
      expect(result.current).toMatchObject(settled);
      expect(api.list).toHaveBeenCalledTimes(2);
      expect(api.selectDefault).toHaveBeenCalledTimes(1);

      if (code === 'forbidden') {
        vi.mocked(api.list).mockResolvedValueOnce({
          roles: [secondRole],
          nextCursor: null,
        });
        await act(async () => result.current.loadMore());
        expect(api.list).toHaveBeenNthCalledWith(
          3,
          serverId,
          secondRole.id,
          expect.any(AbortSignal),
        );
        expect(result.current.loadingMore).toBe(false);
        expect(result.current.defaultRole).toEqual(defaultRole);
        expect(api.selectDefault).toHaveBeenCalledTimes(1);
      } else {
        await act(async () => result.current.submit());
        expect(api.selectDefault).toHaveBeenCalledTimes(1);
        expect(api.list).toHaveBeenCalledTimes(2);
        const fresh = deferred<RolePage>();
        vi.mocked(api.list)
          .mockReturnValueOnce(fresh.promise)
          .mockResolvedValue({
            roles: [role, selectedDefault],
            nextCursor: null,
          });
        act(() => {
          void result.current.refresh();
        });
        expect(api.list).toHaveBeenNthCalledWith(
          3,
          serverId,
          null,
          expect.any(AbortSignal),
        );
        expect(result.current.uncertain).toBe(true);
        await act(async () =>
          fresh.resolve({ roles: [role, selectedDefault], nextCursor: null }),
        );
        expect(result.current.uncertain).toBe(false);
        expect(result.current.defaultRole).toEqual(selectedDefault);
        expect(result.current.selectedDefault).toBeUndefined();
        expect(api.selectDefault).toHaveBeenCalledTimes(1);
        await act(async () => result.current.submit());
        expect(api.selectDefault).toHaveBeenCalledTimes(2);
      }
    },
  );
});
