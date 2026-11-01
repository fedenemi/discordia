import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { useCreateRole, useRoleCatalog } from './hooks';
import {
  RoleError,
  type RolePage,
  type RolesAdapter,
  type ServerRole,
} from './roles';
import {
  deferred,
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

describe('shared role catalog', () => {
  it('retains the exact revision and rejects a mixed-revision page chain', async () => {
    const api = adapter();
    vi.mocked(api.list)
      .mockResolvedValueOnce({
        roles: [role],
        accessVersion: '7',
        nextCursor: role.id,
      })
      .mockResolvedValueOnce({
        roles: [secondRole],
        accessVersion: '8',
        nextCursor: null,
      });
    const { result } = renderHook(() => useRoleCatalog(serverId, api));
    await waitFor(() => expect(result.current.accessVersion).toBe('7'));
    await act(async () => result.current.loadMore());
    expect(result.current.error?.code).toBe('version_conflict');
    expect(result.current.complete).toBe(false);
    expect(result.current.roles).toEqual([role]);
  });
  it('does not call a supplied adapter without an active local session', async () => {
    clearActiveSession();
    const api = adapter();
    const { result } = renderHook(() => useRoleCatalog(serverId, api));
    await waitFor(() =>
      expect(result.current.error?.code).toBe('session_expired'),
    );
    expect(result.current.roles).toEqual([]);
    expect(api.list).not.toHaveBeenCalled();
    await act(async () => result.current.refresh());
    expect(api.list).not.toHaveBeenCalled();
  });
  it('exposes initial loading, an empty loaded catalog, and one request only', async () => {
    const api = adapter();
    const first = deferred<RolePage>();
    vi.mocked(api.list).mockReturnValueOnce(first.promise);
    const { result } = renderHook(() => useRoleCatalog(serverId, api));
    expect(result.current.loading).toBe(true);
    expect(result.current.loaded).toBe(false);
    expect(result.current.roles).toEqual([]);
    await act(async () => first.resolve({ roles: [], nextCursor: null }));
    expect(result.current.loaded).toBe(true);
    expect(result.current.loading).toBe(false);
    expect(result.current.hasMore).toBe(false);
    expect(api.list).toHaveBeenCalledExactlyOnceWith(
      serverId,
      null,
      expect.any(AbortSignal),
    );
    await act(async () => result.current.loadMore());
    expect(api.list).toHaveBeenCalledTimes(1);
  });
  it('merges overlapping pages by ID in contract order, locks same-turn load-more, and refreshes one first page', async () => {
    const api = adapter();
    const next = deferred<RolePage>();
    vi.mocked(api.list)
      .mockResolvedValueOnce({ roles: [role], nextCursor: role.id })
      .mockReturnValueOnce(next.promise)
      .mockResolvedValueOnce({ roles: [secondRole], nextCursor: null });
    const { result } = renderHook(() => useRoleCatalog(serverId, api));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.hasMore).toBe(true);
    act(() => {
      void result.current.loadMore();
      void result.current.loadMore();
    });
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(result.current.loadingMore).toBe(true);
    const changedRole = { ...role, version: 2 };
    await act(async () =>
      next.resolve({
        roles: [changedRole, secondRole],
        nextCursor: secondRole.id,
      }),
    );
    expect(result.current.roles).toEqual([changedRole, secondRole]);
    expect(result.current.nextCursor).toBe(secondRole.id);
    expect(result.current.loadingMore).toBe(false);
    await act(async () => result.current.refresh());
    expect(result.current.roles).toEqual([secondRole]);
    expect(result.current.nextCursor).toBeNull();
    expect(api.list).toHaveBeenNthCalledWith(
      2,
      serverId,
      role.id,
      expect.any(AbortSignal),
    );
    expect(api.list).toHaveBeenNthCalledWith(
      3,
      serverId,
      null,
      expect.any(AbortSignal),
    );
  });
  it('keeps partial pages after a transient load-more failure and retries that page explicitly', async () => {
    const api = adapter();
    vi.mocked(api.list)
      .mockResolvedValueOnce({ roles: [role], nextCursor: role.id })
      .mockRejectedValueOnce(new RoleError('service_unavailable'))
      .mockResolvedValueOnce({ roles: [secondRole], nextCursor: null });
    const { result } = renderHook(() => useRoleCatalog(serverId, api));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    await act(async () => result.current.loadMore());
    expect(result.current.error?.code).toBe('service_unavailable');
    expect(result.current.roles).toEqual([role]);
    expect(result.current.nextCursor).toBe(role.id);
    expect(api.list).toHaveBeenCalledTimes(2);
    await act(async () => result.current.loadMore());
    expect(result.current.roles).toEqual([role, secondRole]);
    expect(result.current.error).toBeUndefined();
  });
  it('retries initial failure by first-page refresh and keeps errors safe', async () => {
    const api = adapter();
    vi.mocked(api.list).mockRejectedValueOnce(
      new Error('private service exception'),
    );
    const { result } = renderHook(() => useRoleCatalog(serverId, api));
    await waitFor(() => expect(result.current.error).toBeDefined());
    expect(result.current.error?.message).not.toContain(
      'private service exception',
    );
    expect(result.current.loaded).toBe(false);
    await act(async () => result.current.refresh());
    expect(result.current.roles).toEqual([role]);
    expect(result.current.loaded).toBe(true);
  });
  it('retains partial completeness through invalid cursor, pending/failed refresh and token renewal until successful pages replace it', async () => {
    const api = adapter();
    const first = deferred<RolePage>();
    const failedRefresh = deferred<RolePage>();
    const recoveredRefresh = deferred<RolePage>();
    vi.mocked(api.list)
      .mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce(new RoleError('invalid_cursor'))
      .mockReturnValueOnce(failedRefresh.promise)
      .mockReturnValueOnce(recoveredRefresh.promise)
      .mockResolvedValueOnce({ roles: [], nextCursor: null });
    const { result } = renderHook(() => useRoleCatalog(serverId, api));
    expect(result.current.complete).toBe(false);
    await act(async () =>
      first.resolve({ roles: [role], nextCursor: role.id }),
    );
    expect(result.current.complete).toBe(false);
    await act(async () => result.current.loadMore());
    expect(result.current.error?.code).toBe('invalid_cursor');
    expect(result.current.complete).toBe(false);
    expect(result.current.nextCursor).toBeNull();
    await act(async () => result.current.loadMore());
    expect(api.list).toHaveBeenCalledTimes(2);
    act(() => {
      void result.current.refresh();
    });
    expect(result.current.loading).toBe(true);
    expect(result.current.roles).toEqual([role]);
    expect(result.current.complete).toBe(false);
    expect(result.current.hasMore).toBe(false);
    act(() => setActiveSession({ ...session, accessToken: 'renewed' }));
    expect(result.current.complete).toBe(false);
    expect(api.list).toHaveBeenCalledTimes(3);
    await act(async () => failedRefresh.reject(new RoleError('network_error')));
    expect(result.current.error?.code).toBe('network_error');
    expect(result.current.roles).toEqual([role]);
    expect(result.current.loaded).toBe(true);
    expect(result.current.complete).toBe(false);
    expect(result.current.hasMore).toBe(false);
    await act(async () => result.current.loadMore());
    expect(api.list).toHaveBeenCalledTimes(3);
    act(() => {
      void result.current.refresh();
    });
    expect(result.current.complete).toBe(false);
    await act(async () =>
      recoveredRefresh.resolve({
        roles: [secondRole],
        nextCursor: secondRole.id,
      }),
    );
    expect(api.list).toHaveBeenLastCalledWith(
      serverId,
      null,
      expect.any(AbortSignal),
    );
    expect(result.current.roles).toEqual([secondRole]);
    expect(result.current.error).toBeUndefined();
    expect(result.current.complete).toBe(false);
    expect(result.current.hasMore).toBe(true);
    await act(async () => result.current.loadMore());
    expect(result.current.complete).toBe(true);
    expect(result.current.hasMore).toBe(false);
    expect(api.list).toHaveBeenCalledTimes(5);
  });

  it.each(['server', 'login'] as const)(
    'clears cached completeness on %s replacement while the new first page is pending',
    async (change) => {
      const api = adapter();
      const replacement = deferred<RolePage>();
      vi.mocked(api.list)
        .mockReturnValueOnce(
          Promise.resolve({ roles: [role], nextCursor: null }),
        )
        .mockReturnValueOnce(replacement.promise);
      const { result, rerender } = renderHook(
        ({ id }) => useRoleCatalog(id, api),
        { initialProps: { id: serverId } },
      );
      await waitFor(() => expect(result.current.loaded).toBe(true));
      expect(result.current.complete).toBe(true);
      act(() => {
        if (change === 'server') rerender({ id: otherServerId });
        else
          setActiveSession({
            ...session,
            identity: { ...session.identity, sessionId: 'replacement' },
          });
      });
      expect(result.current.roles).toEqual([]);
      expect(result.current.loaded).toBe(false);
      expect(result.current.complete).toBe(false);
      await act(async () =>
        replacement.resolve({ roles: [secondRole], nextCursor: secondRole.id }),
      );
      expect(result.current.complete).toBe(false);
      expect(result.current.hasMore).toBe(true);
    },
  );
  it.each([
    'network_error',
    'service_unavailable',
    'unexpected_response',
  ] as const)('retains authorized content after transient %s', async (code) => {
    const api = adapter();
    const { result } = renderHook(() => useRoleCatalog(serverId, api));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.complete).toBe(true);
    vi.mocked(api.list).mockRejectedValueOnce(new RoleError(code));
    await act(async () => result.current.refresh());
    expect(result.current.error?.code).toBe(code);
    expect(result.current.roles).toEqual([role]);
    expect(result.current.complete).toBe(true);
  });
  it.each(['session_expired', 'unavailable', 'forbidden'] as const)(
    'clears loaded metadata and paging after %s',
    async (code) => {
      const api = adapter();
      vi.mocked(api.list).mockResolvedValueOnce({
        roles: [role],
        nextCursor: role.id,
      });
      const { result } = renderHook(() => useRoleCatalog(serverId, api));
      await waitFor(() => expect(result.current.loaded).toBe(true));
      vi.mocked(api.list).mockRejectedValueOnce(new RoleError(code));
      await act(async () => result.current.refresh());
      expect(result.current.error?.code).toBe(code);
      expect(result.current.roles).toEqual([]);
      expect(result.current.nextCursor).toBeNull();
      expect(result.current.hasMore).toBe(false);
      expect(result.current.complete).toBe(false);
    },
  );
  it('cancels a superseded first-page read and ignores its late completion', async () => {
    const api = adapter();
    const late = deferred<RolePage>();
    vi.mocked(api.list).mockReturnValueOnce(late.promise);
    const { result } = renderHook(() => useRoleCatalog(serverId, api));
    await act(async () => result.current.refresh());
    expect(vi.mocked(api.list).mock.calls[0][2].aborted).toBe(true);
    await act(async () =>
      late.resolve({ roles: [secondRole], nextCursor: secondRole.id }),
    );
    expect(result.current.roles).toEqual([role]);
    expect(result.current.nextCursor).toBeNull();
  });
  it.each(['server', 'adapter', 'session', 'user', 'logout'])(
    'retires catalog scope on %s replacement and ignores late pages',
    async (change) => {
      const api = adapter();
      const nextApi = adapter();
      const late = deferred<RolePage>();
      vi.mocked(api.list)
        .mockResolvedValueOnce({ roles: [role], nextCursor: role.id })
        .mockReturnValueOnce(late.promise);
      vi.mocked(nextApi.list).mockResolvedValue({
        roles: [],
        nextCursor: null,
      });
      const { result, rerender } = renderHook(
        ({ scope, source }) => useRoleCatalog(scope, source),
        { initialProps: { scope: serverId, source: api } },
      );
      await waitFor(() => expect(result.current.loaded).toBe(true));
      act(() => {
        void result.current.loadMore();
      });
      act(() => {
        if (change === 'server')
          rerender({ scope: otherServerId, source: nextApi });
        else if (change === 'adapter')
          rerender({ scope: serverId, source: nextApi });
        else if (change === 'logout') clearActiveSession();
        else {
          vi.mocked(api.list).mockResolvedValue({
            roles: [],
            nextCursor: null,
          });
          setActiveSession({
            ...session,
            identity: {
              ...session.identity,
              ...(change === 'session'
                ? { sessionId: 'replacement' }
                : { userId: 'replacement' }),
            },
          });
        }
      });
      expect(result.current.roles).toEqual([]);
      expect(vi.mocked(api.list).mock.calls[1][2].aborted).toBe(true);
      await act(async () =>
        late.resolve({ roles: [secondRole], nextCursor: null }),
      );
      expect(result.current.roles).toEqual([]);
    },
  );
  it('aborts on unmount and keeps loaded pages on same-session token renewal', async () => {
    const api = adapter();
    const late = deferred<RolePage>();
    vi.mocked(api.list)
      .mockResolvedValueOnce({ roles: [role], nextCursor: role.id })
      .mockReturnValueOnce(late.promise);
    const { result, unmount } = renderHook(() => useRoleCatalog(serverId, api));
    await waitFor(() => expect(result.current.loaded).toBe(true));
    act(() => setActiveSession({ ...session, accessToken: 'renewed' }));
    expect(result.current.roles).toEqual([role]);
    expect(api.list).toHaveBeenCalledTimes(1);
    act(() => {
      void result.current.loadMore();
    });
    unmount();
    expect(vi.mocked(api.list).mock.calls[1][2].aborted).toBe(true);
    await act(async () =>
      late.resolve({ roles: [secondRole], nextCursor: null }),
    );
  });
});

describe('shared role creation', () => {
  it('keeps a valid draft without dispatch when the local session is missing', async () => {
    clearActiveSession();
    const api = adapter();
    const { result } = renderHook(() => useCreateRole(serverId, api));
    act(() => result.current.setName(role.name));
    await act(async () => result.current.submit());
    expect(result.current.error?.code).toBe('session_expired');
    expect(result.current.name).toBe(role.name);
    expect(api.create).not.toHaveBeenCalled();
  });
  it('validates before dispatch, then normalizes a valid draft with one synchronous submit lock', async () => {
    const api = adapter();
    const late = deferred<ServerRole>();
    vi.mocked(api.create).mockReturnValueOnce(late.promise);
    const changed = vi.fn();
    const { result } = renderHook(() => useCreateRole(serverId, api, changed));
    await act(async () => result.current.submit());
    expect(result.current.nameError).toEqual(expect.any(String));
    expect(api.create).not.toHaveBeenCalled();
    act(() => result.current.setName('  Study  TEAM  '));
    act(() => {
      void result.current.submit();
      void result.current.submit();
    });
    expect(api.create).toHaveBeenCalledExactlyOnceWith(
      serverId,
      { name: 'Study  TEAM' },
      expect.any(AbortSignal),
    );
    expect(result.current.busy).toBe(true);
    await act(async () => late.resolve(role));
    expect(result.current.busy).toBe(false);
    expect(result.current.created).toEqual(role);
    expect(result.current.nameError).toBeUndefined();
    expect(changed).toHaveBeenCalledExactlyOnceWith(role);
    await act(async () => result.current.submit());
    expect(api.create).toHaveBeenCalledTimes(1);
  });
  it.each([
    'forbidden',
    'unavailable',
    'invalid_input',
    'session_expired',
    'service_unavailable',
  ] as const)(
    'keeps the draft after definitive %s and permits explicit corrected submission',
    async (code) => {
      const api = adapter();
      vi.mocked(api.create).mockRejectedValueOnce(new RoleError(code));
      const changed = vi.fn();
      const { result } = renderHook(() =>
        useCreateRole(serverId, api, changed),
      );
      act(() => result.current.setName('Draft'));
      await act(async () => result.current.submit());
      expect(result.current.name).toBe('Draft');
      expect(result.current.error?.code).toBe(code);
      expect(result.current.busy).toBe(false);
      expect(result.current.created).toBeUndefined();
      expect(changed).not.toHaveBeenCalled();
      act(() => result.current.setName('Study  TEAM'));
      await act(async () => result.current.submit());
      expect(api.create).toHaveBeenCalledTimes(2);
    },
  );
  it('requires reset after success for an intentional second equal-name creation', async () => {
    const api = adapter();
    vi.mocked(api.create)
      .mockResolvedValueOnce(role)
      .mockResolvedValueOnce(secondRole);
    const changed = vi.fn();
    const { result } = renderHook(() => useCreateRole(serverId, api, changed));
    act(() => result.current.setName(role.name));
    await act(async () => result.current.submit());
    act(() => result.current.setName(role.name));
    await act(async () => result.current.submit());
    expect(api.create).toHaveBeenCalledTimes(1);
    act(() => result.current.reset());
    expect(result.current.created).toBeUndefined();
    act(() => result.current.setName(role.name));
    await act(async () => result.current.submit());
    expect(result.current.created).toEqual(secondRole);
    expect(changed).toHaveBeenCalledTimes(2);
  });
  it.each(['sync', 'async'])(
    'preserves creation success after %s consumer refresh failure without replay',
    async (mode) => {
      const api = adapter();
      const changed = vi.fn(() => {
        if (mode === 'sync') throw new Error('private callback');
        return Promise.reject(new Error('private callback'));
      });
      const { result } = renderHook(() =>
        useCreateRole(serverId, api, changed),
      );
      act(() => result.current.setName(role.name));
      await act(async () => result.current.submit());
      expect(result.current.created).toEqual(role);
      expect(result.current.error).toBeUndefined();
      expect(result.current.refreshError?.message).not.toContain(
        'private callback',
      );
      expect(result.current.refreshError).toBeDefined();
      await act(async () => result.current.submit());
      expect(api.create).toHaveBeenCalledTimes(1);
      expect(changed).toHaveBeenCalledTimes(1);
    },
  );
  it('composes authoritative creation with first-page reconciliation and separates catalog failure', async () => {
    const api = adapter();
    vi.mocked(api.list)
      .mockResolvedValueOnce({ roles: [], nextCursor: null })
      .mockRejectedValueOnce(new RoleError('network_error'))
      .mockResolvedValueOnce({ roles: [role], nextCursor: null });
    const { result } = renderHook(() => {
      const catalog = useRoleCatalog(serverId, api);
      const form = useCreateRole(serverId, api, () => catalog.refresh());
      return { catalog, form };
    });
    await waitFor(() => expect(result.current.catalog.loaded).toBe(true));
    act(() => result.current.form.setName(role.name));
    await act(async () => result.current.form.submit());
    expect(result.current.form.created).toEqual(role);
    expect(result.current.form.error).toBeUndefined();
    expect(result.current.catalog.error?.code).toBe('network_error');
    await act(async () => result.current.catalog.refresh());
    expect(result.current.catalog.roles).toEqual([role]);
    expect(api.create).toHaveBeenCalledTimes(1);
  });
  it('keeps an uncertain guard after reads and subsequent definitive rejection; acknowledgement allows one new attempt', async () => {
    const api = adapter();
    vi.mocked(api.create)
      .mockRejectedValueOnce(new RoleError('creation_uncertain'))
      .mockRejectedValueOnce(new RoleError('forbidden'))
      .mockResolvedValueOnce(secondRole);
    const { result } = renderHook(() => ({
      catalog: useRoleCatalog(serverId, api),
      form: useCreateRole(serverId, api),
    }));
    await waitFor(() => expect(result.current.catalog.loaded).toBe(true));
    act(() => result.current.form.setName(role.name));
    await act(async () => result.current.form.submit());
    expect(result.current.form.uncertain).toBe(true);
    expect(result.current.form.acknowledged).toBe(false);
    expect(result.current.form.name).toBe(role.name);
    await act(async () => result.current.catalog.refresh());
    expect(result.current.catalog.roles).toEqual([role]);
    expect(result.current.form.uncertain).toBe(true);
    // A normal reset or successful same-name read cannot identify the lost command.
    act(() => result.current.form.reset());
    act(() => result.current.form.setName(role.name));
    await act(async () => result.current.form.submit());
    expect(api.create).toHaveBeenCalledTimes(1);
    act(() => result.current.form.setAcknowledged(true));
    await act(async () => result.current.form.submit());
    expect(result.current.form.error?.code).toBe('forbidden');
    expect(result.current.form.uncertain).toBe(true);
    expect(result.current.form.acknowledged).toBe(false);
    await act(async () => result.current.form.submit());
    expect(api.create).toHaveBeenCalledTimes(2);
    act(() => result.current.form.setAcknowledged(true));
    await act(async () => result.current.form.submit());
    expect(result.current.form.created).toEqual(secondRole);
    expect(api.create).toHaveBeenCalledTimes(3);
  });
  it('treats a raw mutation exception safely as uncertain without leaking its text', async () => {
    const api = adapter();
    vi.mocked(api.create).mockRejectedValueOnce(
      new Error('private transport details'),
    );
    const { result } = renderHook(() => useCreateRole(serverId, api));
    act(() => result.current.setName(role.name));
    await act(async () => result.current.submit());
    expect(result.current.error?.code).toBe('creation_uncertain');
    expect(result.current.error?.message).not.toContain(
      'private transport details',
    );
    await act(async () => result.current.submit());
    expect(api.create).toHaveBeenCalledTimes(1);
  });
  it.each(
    ['server', 'adapter', 'session', 'user', 'logout'].flatMap((change) => [
      [change, 'success'],
      [change, 'failure'],
    ]),
  )(
    'retires a create on %s change; late %s cannot unlock the new operation',
    async (change, completion) => {
      const api = adapter();
      const nextApi = adapter();
      const old = deferred<ServerRole>();
      const current = deferred<ServerRole>();
      const changed = vi.fn();
      vi.mocked(api.create)
        .mockReturnValueOnce(old.promise)
        .mockReturnValue(current.promise);
      vi.mocked(nextApi.create).mockReturnValue(current.promise);
      const { result, rerender } = renderHook(
        ({ scope, source }) => useCreateRole(scope, source, changed),
        { initialProps: { scope: serverId, source: api } },
      );
      act(() => result.current.setName(role.name));
      act(() => {
        void result.current.submit();
      });
      act(() => {
        if (change === 'server')
          rerender({ scope: otherServerId, source: nextApi });
        else if (change === 'adapter')
          rerender({ scope: serverId, source: nextApi });
        else if (change === 'logout') clearActiveSession();
        else
          setActiveSession({
            ...session,
            identity: {
              ...session.identity,
              ...(change === 'session'
                ? { sessionId: 'new' }
                : { userId: 'new' }),
            },
          });
      });
      expect(result.current.name).toBe('');
      expect(result.current.created).toBeUndefined();
      expect(vi.mocked(api.create).mock.calls[0][2].aborted).toBe(true);
      if (change === 'logout') act(() => setActiveSession(session));
      act(() => result.current.setName('New draft'));
      act(() => {
        void result.current.submit();
      });
      await act(async () => {
        if (completion === 'success') old.resolve(role);
        else old.reject(new RoleError('creation_uncertain'));
      });
      expect(result.current.busy).toBe(true);
      expect(result.current.created).toBeUndefined();
      expect(changed).not.toHaveBeenCalled();
      act(() => {
        void result.current.submit();
      });
      expect(
        vi.mocked(api.create).mock.calls.length +
          vi.mocked(nextApi.create).mock.calls.length,
      ).toBe(2);
      const newRole = {
        ...secondRole,
        ...(change === 'server' ? { serverId: otherServerId } : {}),
      };
      await act(async () => current.resolve(newRole));
      expect(result.current.created).toEqual(newRole);
      expect(changed).toHaveBeenCalledExactlyOnceWith(newRole);
    },
  );
  it('aborts unmounted creation and suppresses callbacks', async () => {
    const api = adapter();
    const late = deferred<ServerRole>();
    const changed = vi.fn();
    vi.mocked(api.create).mockReturnValueOnce(late.promise);
    const { result, unmount } = renderHook(() =>
      useCreateRole(serverId, api, changed),
    );
    act(() => result.current.setName(role.name));
    act(() => {
      void result.current.submit();
    });
    unmount();
    expect(vi.mocked(api.create).mock.calls[0][2].aborted).toBe(true);
    await act(async () => late.resolve(role));
    expect(changed).not.toHaveBeenCalled();
  });
  it('ignores a late callback failure after its creation scope has been replaced', async () => {
    const api = adapter();
    const callback = deferred<void>();
    const changed = vi.fn(() => callback.promise);
    const { result, rerender } = renderHook(
      ({ scope }) => useCreateRole(scope, api, changed),
      { initialProps: { scope: serverId } },
    );
    act(() => result.current.setName(role.name));
    act(() => {
      void result.current.submit();
    });
    await waitFor(() => expect(changed).toHaveBeenCalledOnce());
    rerender({ scope: otherServerId });
    await act(async () =>
      callback.reject(new Error('private callback details')),
    );
    expect(result.current.refreshError).toBeUndefined();
    expect(result.current.created).toBeUndefined();
    expect(result.current.name).toBe('');
  });
  it('keeps the draft, acknowledgement and active create through same-session token renewal', async () => {
    const api = adapter();
    const late = deferred<ServerRole>();
    vi.mocked(api.create)
      .mockRejectedValueOnce(new RoleError('creation_uncertain'))
      .mockReturnValueOnce(late.promise);
    const changed = vi.fn();
    const { result } = renderHook(() => useCreateRole(serverId, api, changed));
    act(() => result.current.setName(role.name));
    await act(async () => result.current.submit());
    act(() => {
      result.current.setAcknowledged(true);
      setActiveSession({ ...session, accessToken: 'renewed' });
    });
    expect(result.current.name).toBe(role.name);
    expect(result.current.acknowledged).toBe(true);
    act(() => {
      void result.current.submit();
    });
    act(() => setActiveSession({ ...session, accessToken: 'renewed-again' }));
    expect(result.current.busy).toBe(true);
    expect(vi.mocked(api.create).mock.calls[1][2].aborted).toBe(false);
    await act(async () => late.resolve(role));
    expect(result.current.created).toEqual(role);
    expect(changed).toHaveBeenCalledOnce();
  });
});
