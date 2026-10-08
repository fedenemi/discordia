import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { createElement, StrictMode, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { useDeleteRole, useRoleCatalog } from './hooks';
import { RoleError, type RolePage, type RolesAdapter } from './roles';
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
    replacePermissions: vi.fn(async () => role),
    delete: vi.fn(async () => {}),
  };
}
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

describe('shared role deletion lifecycle', () => {
  it('locks same-turn and pending actions, captures observed input, and stays locked after success until reset', async () => {
    const api = adapter();
    const mutation = deferred<void>();
    const callback = deferred<void>();
    const reconciled = vi.fn(() => callback.promise);
    vi.mocked(api.delete).mockReturnValueOnce(mutation.promise);
    const { result } = renderHook(() =>
      useDeleteRole(serverId, api, reconciled),
    );
    expect(result.current).toMatchObject({
      busy: false,
      uncertain: false,
      acknowledged: false,
    });
    expect(result.current.deleted).toBeUndefined();
    const selected = { ...role, version: 7 };
    act(() => {
      void result.current.submit(selected);
      void result.current.submit(secondRole);
    });
    selected.version = 8;
    expect(api.delete).toHaveBeenCalledExactlyOnceWith(
      serverId,
      { roleId: role.id, version: 7 },
      expect.any(AbortSignal),
    );
    expect(result.current.busy).toBe(true);
    expect(result.current.deleted).toBeUndefined();
    act(() => result.current.reset());
    await act(async () => result.current.submit(secondRole));
    expect(api.delete).toHaveBeenCalledTimes(1);
    await act(async () => mutation.resolve());
    expect(result.current.deleted).toEqual({ ...role, version: 7 });
    expect(reconciled).toHaveBeenCalledExactlyOnceWith({ ...role, version: 7 });
    expect(result.current.busy).toBe(true);
    act(() => result.current.reset());
    await act(async () => result.current.submit(secondRole));
    expect(api.delete).toHaveBeenCalledTimes(1);
    await act(async () => callback.resolve());
    expect(result.current.busy).toBe(false);
    await act(async () => result.current.submit(secondRole));
    expect(api.delete).toHaveBeenCalledTimes(1);
    act(() => result.current.reset());
    expect(result.current.deleted).toBeUndefined();
    await act(async () => result.current.submit(secondRole));
    expect(api.delete).toHaveBeenCalledTimes(2);
    expect(result.current.deleted).toEqual(secondRole);
  });
  it.each([
    [{ ...role, isDefault: true }, 'default_role'],
    [{ ...role, serverId: otherServerId }, 'invalid_input'],
  ] as const)(
    'rejects protected-default hints and cross-server input before dispatch',
    async (target, code) => {
      const api = adapter();
      const reconciled = vi.fn();
      const { result } = renderHook(() =>
        useDeleteRole(serverId, api, reconciled),
      );
      await act(async () => result.current.submit(target));
      expect(result.current.error?.code).toBe(code);
      expect(result.current.deleted).toBeUndefined();
      expect(result.current.uncertain).toBe(false);
      expect(api.delete).not.toHaveBeenCalled();
      expect(reconciled).not.toHaveBeenCalled();
    },
  );
  it('sends nothing without an active local session', async () => {
    clearActiveSession();
    const api = adapter();
    const { result } = renderHook(() => useDeleteRole(serverId, api));
    await act(async () => result.current.submit(role));
    expect(result.current.error?.code).toBe('session_expired');
    expect(api.delete).not.toHaveBeenCalled();
  });
  it.each([
    'default_role',
    'version_conflict',
    'unavailable',
    'deletion_uncertain',
  ] as const)(
    'reconciles %s without claiming this client deleted the target',
    async (code) => {
      const api = adapter();
      const reconciled = vi.fn();
      vi.mocked(api.delete).mockRejectedValueOnce(new RoleError(code));
      const { result } = renderHook(() =>
        useDeleteRole(serverId, api, reconciled),
      );
      await act(async () => result.current.submit(role));
      expect(result.current.error?.code).toBe(code);
      expect(result.current.deleted).toBeUndefined();
      expect(result.current.uncertain).toBe(code === 'deletion_uncertain');
      expect(reconciled).toHaveBeenCalledExactlyOnceWith(role);
      expect(api.delete).toHaveBeenCalledTimes(1);
    },
  );
  it.each([
    'forbidden',
    'invalid_input',
    'session_expired',
    'cancelled',
    'service_unavailable',
  ] as const)(
    'keeps definitive %s separate from uncertainty and allows an explicit corrected attempt',
    async (code) => {
      const api = adapter();
      const reconciled = vi.fn();
      vi.mocked(api.delete).mockRejectedValueOnce(new RoleError(code));
      const { result } = renderHook(() =>
        useDeleteRole(serverId, api, reconciled),
      );
      await act(async () => result.current.submit(role));
      expect(result.current.error?.code).toBe(code);
      expect(result.current.uncertain).toBe(false);
      expect(result.current.deleted).toBeUndefined();
      expect(reconciled).not.toHaveBeenCalled();
      expect(api.delete).toHaveBeenCalledTimes(1);
      await act(async () => result.current.submit(role));
      expect(api.delete).toHaveBeenCalledTimes(2);
      expect(result.current.deleted).toEqual(role);
    },
  );
  it('isolates callback failure from acknowledged deletion, hides raw feedback, and never resends', async () => {
    const api = adapter();
    const reconciled = vi.fn(async () => {
      throw new Error('private callback details');
    });
    const { result } = renderHook(() =>
      useDeleteRole(serverId, api, reconciled),
    );
    await act(async () => result.current.submit(role));
    expect(result.current.deleted).toEqual(role);
    expect(result.current.error).toBeUndefined();
    expect(result.current.uncertain).toBe(false);
    expect(result.current.refreshError?.code).toBe('unexpected_response');
    expect(result.current.refreshError?.message).not.toContain(
      'private callback details',
    );
    await act(async () => result.current.submit(role));
    expect(api.delete).toHaveBeenCalledTimes(1);
    expect(reconciled).toHaveBeenCalledTimes(1);
  });
  it('holds the uncertainty guard while reconciliation is pending', async () => {
    const api = adapter();
    const callback = deferred<void>();
    const reconciled = vi.fn(() => callback.promise);
    vi.mocked(api.delete).mockRejectedValueOnce(
      new RoleError('deletion_uncertain'),
    );
    const { result } = renderHook(() =>
      useDeleteRole(serverId, api, reconciled),
    );
    act(() => {
      void result.current.submit(role);
    });
    await waitFor(() => expect(reconciled).toHaveBeenCalledOnce());
    expect(result.current.busy).toBe(true);
    expect(result.current.uncertain).toBe(true);
    act(() => {
      result.current.reset();
      result.current.setAcknowledged(true);
    });
    await act(async () => result.current.submit(role));
    expect(api.delete).toHaveBeenCalledTimes(1);
    await act(async () => callback.resolve());
    expect(result.current.busy).toBe(false);
    expect(result.current.acknowledged).toBe(false);
    await act(async () => result.current.submit(role));
    expect(api.delete).toHaveBeenCalledTimes(1);
  });
  it('keeps mutation conflict when reconciliation separately fails', async () => {
    const api = adapter();
    vi.mocked(api.delete).mockRejectedValueOnce(
      new RoleError('version_conflict'),
    );
    const { result } = renderHook(() =>
      useDeleteRole(serverId, api, async () => {
        throw new RoleError('network_error');
      }),
    );
    await act(async () => result.current.submit(role));
    expect(result.current.error?.code).toBe('version_conflict');
    expect(result.current.refreshError?.code).toBe('network_error');
    expect(result.current.deleted).toBeUndefined();
    expect(api.delete).toHaveBeenCalledTimes(1);
  });
  it('requires explicit acknowledgement after uncertainty; reset and a later 404 cannot prove deletion', async () => {
    const api = adapter();
    const reconciled = vi.fn();
    vi.mocked(api.delete)
      .mockRejectedValueOnce(new RoleError('deletion_uncertain'))
      .mockRejectedValueOnce(new RoleError('unavailable'))
      .mockResolvedValueOnce(undefined);
    const { result } = renderHook(() =>
      useDeleteRole(serverId, api, reconciled),
    );
    await act(async () => result.current.submit(role));
    expect(result.current.uncertain).toBe(true);
    expect(result.current.acknowledged).toBe(false);
    act(() => result.current.reset());
    expect(result.current.uncertain).toBe(true);
    await act(async () => result.current.submit(role));
    expect(api.delete).toHaveBeenCalledTimes(1);
    act(() => result.current.setAcknowledged(true));
    await act(async () => result.current.submit(role));
    expect(result.current.error?.code).toBe('unavailable');
    expect(result.current.deleted).toBeUndefined();
    expect(result.current.uncertain).toBe(true);
    expect(result.current.acknowledged).toBe(false);
    await act(async () => result.current.submit(role));
    expect(api.delete).toHaveBeenCalledTimes(2);
    act(() => result.current.setAcknowledged(true));
    await act(async () => result.current.submit(role));
    expect(result.current.deleted).toEqual(role);
    expect(result.current.uncertain).toBe(false);
    expect(result.current.acknowledged).toBe(false);
    expect(reconciled).toHaveBeenCalledTimes(3);
  });
  it('treats raw adapter failures as safe uncertain dispatched outcomes', async () => {
    const api = adapter();
    const reconciled = vi.fn();
    vi.mocked(api.delete).mockRejectedValueOnce(
      new Error('private transport details'),
    );
    const { result } = renderHook(() =>
      useDeleteRole(serverId, api, reconciled),
    );
    await act(async () => result.current.submit(role));
    expect(result.current.error?.code).toBe('deletion_uncertain');
    expect(result.current.error?.message).not.toContain(
      'private transport details',
    );
    expect(result.current.uncertain).toBe(true);
    expect(reconciled).toHaveBeenCalledExactlyOnceWith(role);
    await act(async () => result.current.submit(role));
    expect(api.delete).toHaveBeenCalledTimes(1);
  });
  it('blocks current and retained submit after uncertainty until explicitly acknowledged', async () => {
    const api = adapter();
    const reconciled = vi.fn();
    vi.mocked(api.delete)
      .mockRejectedValue(new RoleError('forbidden'))
      .mockRejectedValueOnce(new RoleError('deletion_uncertain'));
    const { result } = renderHook(() =>
      useDeleteRole(serverId, api, reconciled),
    );
    const retainedSubmit = result.current.submit;
    await act(async () => retainedSubmit(role));
    expect(result.current.uncertain).toBe(true);
    expect(result.current.acknowledged).toBe(false);
    expect(result.current.busy).toBe(false);
    await act(async () => result.current.submit(role));
    expect(api.delete).toHaveBeenCalledTimes(1);
    await act(async () => retainedSubmit(role));
    expect(api.delete).toHaveBeenCalledTimes(1);
    expect(reconciled).toHaveBeenCalledExactlyOnceWith(role);
    expect(result.current.uncertain).toBe(true);
    expect(result.current.acknowledged).toBe(false);
  });
  it('consumes acknowledgement once and blocks retained callbacks again after definitive rejection', async () => {
    const api = adapter();
    const nextAttempt = deferred<void>();
    vi.mocked(api.delete)
      .mockRejectedValueOnce(new RoleError('deletion_uncertain'))
      .mockReturnValueOnce(nextAttempt.promise)
      .mockRejectedValue(new RoleError('forbidden'));
    const { result } = renderHook(() => useDeleteRole(serverId, api));
    const retainedSubmit = result.current.submit;
    await act(async () => result.current.submit(role));
    act(() => result.current.setAcknowledged(true));
    const retainedAcknowledgedSubmit = result.current.submit;
    act(() => {
      void result.current.submit(role);
      void retainedSubmit(role);
      void retainedAcknowledgedSubmit(role);
    });
    expect(api.delete).toHaveBeenCalledTimes(2);
    expect(result.current.busy).toBe(true);
    expect(result.current.acknowledged).toBe(false);
    await act(async () => nextAttempt.reject(new RoleError('forbidden')));
    expect(result.current.error?.code).toBe('forbidden');
    expect(result.current.uncertain).toBe(true);
    expect(result.current.acknowledged).toBe(false);
    await act(async () => result.current.submit(role));
    expect(api.delete).toHaveBeenCalledTimes(2);
    await act(async () => retainedSubmit(role));
    expect(api.delete).toHaveBeenCalledTimes(2);
    await act(async () => retainedAcknowledgedSubmit(role));
    expect(api.delete).toHaveBeenCalledTimes(2);
    expect(result.current.uncertain).toBe(true);
    expect(result.current.acknowledged).toBe(false);
  });
});

describe('catalog and represented assignment reconciliation', () => {
  it('refreshes from page one and delegates assignment invalidation/reload without inferring overlapping grants', async () => {
    const api = adapter();
    const refresh = deferred<RolePage>();
    vi.mocked(api.list)
      .mockResolvedValueOnce({ roles: [role], nextCursor: role.id })
      .mockResolvedValueOnce({ roles: [secondRole], nextCursor: null })
      .mockReturnValueOnce(refresh.promise);
    // Consumer-owned represented data. Shared has no assignment reader or
    // effective-grant calculator; only this explicit callback may replace it.
    const represented = {
      stale: false,
      roles: [role.id, secondRole.id],
      grants: [...secondRole.permissions],
    };
    const reloadAssignments = vi.fn(async () => {
      represented.roles = [secondRole.id];
      represented.stale = false;
    });
    const invalidateAssignments = vi.fn(() => {
      represented.stale = true;
    });
    const { result } = renderHook(() => {
      const catalog = useRoleCatalog(serverId, api);
      const deletion = useDeleteRole(serverId, api, async () => {
        invalidateAssignments();
        await catalog.refresh();
        await reloadAssignments();
      });
      return { catalog, deletion };
    });
    await waitFor(() => expect(result.current.catalog.loaded).toBe(true));
    await act(async () => result.current.catalog.loadMore());
    expect(result.current.catalog.roles).toEqual([role, secondRole]);
    act(() => {
      void result.current.deletion.submit(role);
    });
    await waitFor(() => expect(invalidateAssignments).toHaveBeenCalledOnce());
    expect(api.list).toHaveBeenLastCalledWith(
      serverId,
      null,
      expect.any(AbortSignal),
    );
    expect(represented.stale).toBe(true);
    expect(represented.roles).toEqual([role.id, secondRole.id]);
    expect(represented.grants).toEqual(secondRole.permissions);
    expect(reloadAssignments).not.toHaveBeenCalled();
    await act(async () =>
      refresh.resolve({ roles: [secondRole], nextCursor: null }),
    );
    expect(result.current.catalog.roles).toEqual([secondRole]);
    expect(reloadAssignments).toHaveBeenCalledOnce();
    expect(represented.roles).toEqual([secondRole.id]);
    expect(represented.grants).toEqual(secondRole.permissions);
    expect(result.current.deletion.deleted).toEqual(role);
    expect(api.delete).toHaveBeenCalledTimes(1);
  });
  it('records read failure in catalog.error without reversing deletion or fabricating a rejected callback', async () => {
    const api = adapter();
    const invalidated = vi.fn();
    vi.mocked(api.list)
      .mockResolvedValueOnce({ roles: [role], nextCursor: null })
      .mockRejectedValueOnce(new RoleError('network_error'));
    const { result } = renderHook(() => {
      const catalog = useRoleCatalog(serverId, api);
      const deletion = useDeleteRole(serverId, api, async () => {
        invalidated();
        await catalog.refresh();
      });
      return { catalog, deletion };
    });
    await waitFor(() => expect(result.current.catalog.loaded).toBe(true));
    await act(async () => result.current.deletion.submit(role));
    expect(result.current.deletion.deleted).toEqual(role);
    expect(result.current.deletion.error).toBeUndefined();
    expect(result.current.deletion.refreshError).toBeUndefined();
    expect(result.current.catalog.error?.code).toBe('network_error');
    expect(invalidated).toHaveBeenCalledOnce();
    await act(async () => result.current.deletion.submit(role));
    expect(api.delete).toHaveBeenCalledTimes(1);
  });
  it('does not clear uncertainty merely because the target is absent from a partial first page', async () => {
    const api = adapter();
    vi.mocked(api.list).mockResolvedValue({
      roles: [secondRole],
      nextCursor: secondRole.id,
    });
    vi.mocked(api.delete).mockRejectedValueOnce(
      new RoleError('deletion_uncertain'),
    );
    const { result } = renderHook(() => {
      const catalog = useRoleCatalog(serverId, api);
      return {
        catalog,
        deletion: useDeleteRole(serverId, api, () => catalog.refresh()),
      };
    });
    await waitFor(() => expect(result.current.catalog.loaded).toBe(true));
    await act(async () => result.current.deletion.submit(role));
    expect(result.current.catalog.roles).toEqual([secondRole]);
    expect(result.current.catalog.hasMore).toBe(true);
    expect(result.current.deletion.uncertain).toBe(true);
    expect(result.current.deletion.deleted).toBeUndefined();
    await act(async () => result.current.deletion.submit(role));
    expect(api.delete).toHaveBeenCalledTimes(1);
    expect(api.list).toHaveBeenCalledTimes(2);
  });
});

describe('deletion scope ownership', () => {
  it.each(
    ['server', 'adapter', 'session', 'user', 'logout'].flatMap((change) => [
      [change, 'success'],
      [change, 'failure'],
    ]),
  )(
    'retires %s scope; late %s cannot reconcile or unlock current work',
    async (change, completion) => {
      const api = adapter();
      const nextApi = adapter();
      const reconciled = vi.fn();
      const old = deferred<void>();
      const current = deferred<void>();
      vi.mocked(api.delete)
        .mockReturnValueOnce(old.promise)
        .mockReturnValue(current.promise);
      vi.mocked(nextApi.delete).mockReturnValue(current.promise);
      const { result, rerender } = renderHook(
        ({ scope, source }) => useDeleteRole(scope, source, reconciled),
        { initialProps: { scope: serverId, source: api } },
      );
      const retiredSubmit = result.current.submit;
      act(() => {
        void result.current.submit(role);
      });
      act(() => {
        if (change === 'server')
          rerender({ scope: otherServerId, source: api });
        else if (change === 'adapter')
          rerender({ scope: serverId, source: nextApi });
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
      expect(vi.mocked(api.delete).mock.calls[0][2].aborted).toBe(true);
      expect(result.current.deleted).toBeUndefined();
      expect(result.current.uncertain).toBe(false);
      if (change === 'logout') act(() => setActiveSession(session));
      const target = {
        ...secondRole,
        ...(change === 'server' ? { serverId: otherServerId } : {}),
      };
      act(() => {
        void result.current.submit(target);
      });
      await act(async () => {
        if (completion === 'success') old.resolve();
        else old.reject(new RoleError('deletion_uncertain'));
      });
      expect(result.current.busy).toBe(true);
      expect(result.current.deleted).toBeUndefined();
      expect(result.current.uncertain).toBe(false);
      expect(reconciled).not.toHaveBeenCalled();
      await act(async () => retiredSubmit(role));
      await act(async () => result.current.submit(target));
      expect(
        vi.mocked(api.delete).mock.calls.length +
          vi.mocked(nextApi.delete).mock.calls.length,
      ).toBe(2);
      await act(async () => current.resolve());
      expect(result.current.deleted).toEqual(target);
      expect(reconciled).toHaveBeenCalledExactlyOnceWith(target);
    },
  );
  it('aborts unmounted deletion and suppresses its callback', async () => {
    const api = adapter();
    const late = deferred<void>();
    const reconciled = vi.fn();
    vi.mocked(api.delete).mockReturnValueOnce(late.promise);
    const { result, unmount } = renderHook(() =>
      useDeleteRole(serverId, api, reconciled),
    );
    act(() => {
      void result.current.submit(role);
    });
    unmount();
    expect(vi.mocked(api.delete).mock.calls[0][2].aborted).toBe(true);
    await act(async () => late.resolve());
    expect(reconciled).not.toHaveBeenCalled();
  });
  it('never admits a retained idle submit after unmount with the same logical session', async () => {
    const api = adapter();
    const reconciled = vi.fn();
    const { result, unmount } = renderHook(() =>
      useDeleteRole(serverId, api, reconciled),
    );
    const retainedSubmit = result.current.submit;
    unmount();
    await act(async () => retainedSubmit(role));
    expect(api.delete).not.toHaveBeenCalled();
    expect(reconciled).not.toHaveBeenCalled();
  });
  it('never admits retained submit during or after pending unmount retirement', async () => {
    const api = adapter();
    const late = deferred<void>();
    const reconciled = vi.fn();
    vi.mocked(api.delete).mockReturnValueOnce(late.promise);
    const { result, unmount } = renderHook(() =>
      useDeleteRole(serverId, api, reconciled),
    );
    const retainedSubmit = result.current.submit;
    act(() => {
      void retainedSubmit(role);
    });
    unmount();
    expect(vi.mocked(api.delete).mock.calls[0][2].aborted).toBe(true);
    await act(async () => retainedSubmit(secondRole));
    expect(api.delete).toHaveBeenCalledTimes(1);
    expect(reconciled).not.toHaveBeenCalled();
    await act(async () => late.resolve());
    await act(async () => retainedSubmit(secondRole));
    expect(api.delete).toHaveBeenCalledTimes(1);
    expect(reconciled).not.toHaveBeenCalled();
  });
  it('admits commands for live StrictMode owners and a fresh remount', async () => {
    const api = adapter();
    const reconciled = vi.fn();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(StrictMode, null, children);
    const first = renderHook(() => useDeleteRole(serverId, api, reconciled), {
      wrapper,
    });
    await act(async () => first.result.current.submit(role));
    expect(first.result.current.deleted).toEqual(role);
    first.unmount();
    const next = renderHook(() => useDeleteRole(serverId, api, reconciled), {
      wrapper,
    });
    await act(async () => next.result.current.submit(secondRole));
    expect(next.result.current.deleted).toEqual(secondRole);
    expect(api.delete).toHaveBeenCalledTimes(2);
    expect(reconciled.mock.calls).toEqual([[role], [secondRole]]);
  });
  it.each(['success', 'failure'])(
    'ignores late reconciliation %s after scope replacement',
    async (completion) => {
      const api = adapter();
      const callback = deferred<void>();
      const reconciled = vi.fn(() => callback.promise);
      const { result, rerender } = renderHook(
        ({ scope }) => useDeleteRole(scope, api, reconciled),
        { initialProps: { scope: serverId } },
      );
      act(() => {
        void result.current.submit(role);
      });
      await waitFor(() => expect(reconciled).toHaveBeenCalledOnce());
      rerender({ scope: otherServerId });
      await act(async () => {
        if (completion === 'success') callback.resolve();
        else callback.reject(new Error('private callback details'));
      });
      expect(result.current.deleted).toBeUndefined();
      expect(result.current.refreshError).toBeUndefined();
      expect(result.current.busy).toBe(false);
    },
  );
  it('preserves acknowledgement and an active mutation through same-session token renewal', async () => {
    const api = adapter();
    const late = deferred<void>();
    const reconciled = vi.fn();
    vi.mocked(api.delete)
      .mockRejectedValueOnce(new RoleError('deletion_uncertain'))
      .mockReturnValueOnce(late.promise);
    const { result } = renderHook(() =>
      useDeleteRole(serverId, api, reconciled),
    );
    await act(async () => result.current.submit(role));
    act(() => {
      result.current.setAcknowledged(true);
      setActiveSession({ ...session, accessToken: 'renewed' });
    });
    expect(result.current.acknowledged).toBe(true);
    expect(result.current.uncertain).toBe(true);
    act(() => {
      void result.current.submit(role);
    });
    act(() => setActiveSession({ ...session, accessToken: 'renewed-again' }));
    expect(result.current.busy).toBe(true);
    expect(vi.mocked(api.delete).mock.calls[1][2].aborted).toBe(false);
    await act(async () => late.resolve());
    expect(result.current.deleted).toEqual(role);
    expect(reconciled).toHaveBeenCalledTimes(2);
    act(() =>
      setActiveSession({ ...session, accessToken: 'renewed-after-success' }),
    );
    await act(async () => result.current.submit(secondRole));
    expect(api.delete).toHaveBeenCalledTimes(2);
    expect(result.current.deleted).toEqual(role);
  });
});
