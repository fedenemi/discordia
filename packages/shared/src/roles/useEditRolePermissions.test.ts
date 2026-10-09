import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  getActiveSession,
  setActiveSession,
} from '../auth/activeSession';
import { useEditRolePermissions } from '../index';
import { useRoleCatalog } from './hooks';
import {
  RoleError,
  type RolePage,
  type RolePermission,
  type RolesAdapter,
  type ServerRole,
} from './roles';
import {
  deferred,
  otherServerId,
  role,
  secondRole,
  serverId,
  session,
} from './testFixtures';

const desired: readonly RolePermission[] = ['manage_messages', 'view_channels'];
const updated: ServerRole = { ...role, permissions: desired, version: 9 };
function adapter(): RolesAdapter {
  return {
    list: vi.fn(async () => ({ roles: [role], nextCursor: null })),
    create: vi.fn(async () => role),
    selectDefault: vi.fn(async () => role),
    replacePermissions: vi.fn(async () => updated),
    delete: vi.fn(async () => {}),
  };
}
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

describe('shared role permission draft and intentional replacement', () => {
  it('initializes a copied explicit draft only after the loaded role is supplied', () => {
    const api = adapter();
    const { result, rerender } = renderHook(
      ({ selected }: { selected: ServerRole | undefined }) =>
        useEditRolePermissions(selected, api),
      { initialProps: { selected: undefined as ServerRole | undefined } },
    );
    expect(result.current.permissions).toEqual([]);
    expect(result.current.updated).toBeUndefined();
    rerender({ selected: role });
    expect(result.current.permissions).toEqual(role.permissions);
    expect(result.current.permissions).not.toBe(role.permissions);
    expect(api.replacePermissions).not.toHaveBeenCalled();
  });
  it('does not submit without a loaded role or local session', async () => {
    const api = adapter();
    const { result, rerender } = renderHook(
      ({ selected }: { selected: ServerRole | undefined }) =>
        useEditRolePermissions(selected, api),
      { initialProps: { selected: undefined as ServerRole | undefined } },
    );
    await act(async () => result.current.submit());
    expect(api.replacePermissions).not.toHaveBeenCalled();
    clearActiveSession();
    rerender({ selected: role });
    await act(async () => result.current.submit());
    expect(result.current.error?.code).toBe('session_expired');
    expect(api.replacePermissions).not.toHaveBeenCalled();
  });
  it.each(
    [null, 'speak', ['private'], [1]].map((permissions) => ({ permissions })),
  )(
    'rejects runtime permissions %j locally with safe field feedback',
    async ({ permissions }) => {
      const api = adapter();
      const { result } = renderHook(() => useEditRolePermissions(role, api));
      act(() =>
        result.current.setPermissions(permissions as readonly RolePermission[]),
      );
      await act(async () => result.current.submit());
      expect(result.current.permissionsError).toEqual(expect.any(String));
      expect(api.replacePermissions).not.toHaveBeenCalled();
    },
  );
  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1'])(
    'rejects an invalid observed revision %s before dispatch',
    async (version) => {
      const api = adapter();
      const { result } = renderHook(() =>
        useEditRolePermissions({ ...role, version: version as number }, api),
      );
      await act(async () => result.current.submit());
      expect(result.current.versionError).toEqual(expect.any(String));
      expect(api.replacePermissions).not.toHaveBeenCalled();
    },
  );
  it.each([{ permissions: [] }, { permissions: role.permissions }])(
    'submits empty/no-op grants with the observed version (%j)',
    async ({ permissions }) => {
      const api = adapter();
      const returned = { ...role, permissions };
      vi.mocked(api.replacePermissions).mockResolvedValue(returned);
      const { result } = renderHook(() => useEditRolePermissions(role, api));
      act(() => result.current.setPermissions(permissions));
      await act(async () => result.current.submit());
      expect(api.replacePermissions).toHaveBeenCalledExactlyOnceWith(
        serverId,
        role.id,
        { permissions, version: role.version },
        expect.any(AbortSignal),
      );
      expect(result.current.updated).toEqual(returned);
    },
  );
  it('normalizes drafts and locks duplicate submits synchronously, then adopts the authoritative revision', async () => {
    const api = adapter();
    const pending = deferred<ServerRole>();
    vi.mocked(api.replacePermissions).mockReturnValueOnce(pending.promise);
    const notify = vi.fn();
    const { result } = renderHook(() =>
      useEditRolePermissions(role, api, notify),
    );
    act(() =>
      result.current.setPermissions([
        'view_channels',
        'manage_messages',
        'view_channels',
      ]),
    );
    act(() => {
      void result.current.submit();
      void result.current.submit();
    });
    expect(api.replacePermissions).toHaveBeenCalledTimes(1);
    expect(result.current.busy).toBe(true);
    expect(notify).not.toHaveBeenCalled();
    await act(async () => pending.resolve(updated));
    expect(result.current.busy).toBe(false);
    expect(result.current.updated).toEqual(updated);
    expect(result.current.permissions).toEqual(desired);
    expect(notify).toHaveBeenCalledExactlyOnceWith(updated);
    act(() => result.current.setPermissions([]));
    vi.mocked(api.replacePermissions).mockResolvedValueOnce({
      ...updated,
      permissions: [],
      version: 10,
    });
    await act(async () => result.current.submit());
    expect(api.replacePermissions).toHaveBeenNthCalledWith(
      2,
      serverId,
      role.id,
      { permissions: [], version: 9 },
      expect.any(AbortSignal),
    );
    expect(result.current.updated?.version).toBe(10);
  });
  it('acknowledges the mutation while its callback is pending and separates callback failure', async () => {
    const api = adapter();
    const refreshing = deferred<void>();
    const notify = vi.fn(() => refreshing.promise);
    const { result } = renderHook(() =>
      useEditRolePermissions(role, api, notify),
    );
    act(() => result.current.setPermissions(desired));
    let submission!: Promise<void>;
    act(() => {
      submission = result.current.submit();
    });
    await waitFor(() => expect(result.current.updated).toEqual(updated));
    expect(notify).toHaveBeenCalledExactlyOnceWith(updated);
    expect(result.current.error).toBeUndefined();
    await act(async () => {
      refreshing.reject(new Error('private callback failure'));
      await submission;
    });
    expect(result.current.updated).toEqual(updated);
    expect(result.current.refreshError?.message).toEqual(expect.any(String));
    expect(result.current.refreshError?.message).not.toContain('private');
    expect(result.current.error).toBeUndefined();
    expect(result.current.requiresReload).toBe(false);
    expect(api.replacePermissions).toHaveBeenCalledTimes(1);
  });
  it.each([
    'invalid_input',
    'own_administrator_removal',
    'service_unavailable',
  ] as const)(
    'preserves the draft after definitive %s and permits correction',
    async (code) => {
      const api = adapter();
      vi.mocked(api.replacePermissions).mockRejectedValueOnce(
        new RoleError(code),
      );
      const notify = vi.fn();
      const { result } = renderHook(() =>
        useEditRolePermissions(role, api, notify),
      );
      act(() => result.current.setPermissions(desired));
      await act(async () => result.current.submit());
      expect(result.current.error?.code).toBe(code);
      expect(result.current.permissions).toEqual(desired);
      expect(result.current.requiresReload).toBe(false);
      expect(notify).not.toHaveBeenCalled();
      act(() => result.current.setPermissions(['administrator']));
      await act(async () => result.current.submit());
      expect(api.replacePermissions).toHaveBeenCalledTimes(2);
    },
  );
  it.each(['version_conflict', 'conflict', 'update_uncertain'] as const)(
    'requires an explicit fresh-role review/rebase after %s and never replays',
    async (code) => {
      const api = adapter();
      vi.mocked(api.replacePermissions).mockRejectedValueOnce(
        new RoleError(code),
      );
      const { result, rerender } = renderHook(
        ({ selected }) => useEditRolePermissions(selected, api),
        { initialProps: { selected: role } },
      );
      act(() => result.current.setPermissions(desired));
      await act(async () => result.current.submit());
      expect(result.current.error?.code).toBe(code);
      expect(result.current.requiresReload).toBe(true);
      expect(result.current.permissions).toEqual(desired);
      act(() => result.current.setPermissions([]));
      await act(async () => result.current.submit());
      expect(api.replacePermissions).toHaveBeenCalledTimes(1);
      const fresh = {
        ...role,
        version: 4,
        permissions: ['view_channels'] as const,
      };
      rerender({ selected: fresh });
      expect(result.current.permissions).toEqual([]);
      expect(result.current.requiresReload).toBe(true);
      act(() => result.current.resetFromRole(fresh));
      expect(result.current.permissions).toEqual(fresh.permissions);
      expect(result.current.requiresReload).toBe(false);
      act(() => result.current.setPermissions(desired));
      await act(async () => result.current.submit());
      expect(api.replacePermissions).toHaveBeenLastCalledWith(
        serverId,
        role.id,
        { permissions: desired, version: 4 },
        expect.any(AbortSignal),
      );
    },
  );
  it('treats an unclassified adapter exception safely as update uncertainty', async () => {
    const api = adapter();
    vi.mocked(api.replacePermissions).mockRejectedValueOnce(
      new Error('private exception'),
    );
    const { result } = renderHook(() => useEditRolePermissions(role, api));
    act(() => result.current.setPermissions(desired));
    await act(async () => result.current.submit());
    expect(result.current.error?.code).toBe('update_uncertain');
    expect(result.current.error?.message).not.toContain('private');
    expect(result.current.requiresReload).toBe(true);
  });
  it('preserves a definitive denial draft with safe authoritative feedback', async () => {
    const api = adapter();
    vi.mocked(api.replacePermissions).mockRejectedValueOnce(
      new RoleError('forbidden'),
    );
    const { result } = renderHook(() => useEditRolePermissions(role, api));
    act(() => result.current.setPermissions(desired));
    await act(async () => result.current.submit());
    expect(result.current.error?.code).toBe('forbidden');
    expect(result.current.permissions).toEqual(desired);
    expect(result.current.updated).toBeUndefined();
    expect(api.replacePermissions).toHaveBeenCalledTimes(1);
  });
  it.each(['unavailable', 'session_expired'] as const)(
    'retires unusable state after authoritative %s',
    async (code) => {
      const api = adapter();
      vi.mocked(api.replacePermissions).mockRejectedValueOnce(
        new RoleError(code),
      );
      const notify = vi.fn();
      const { result } = renderHook(() =>
        useEditRolePermissions(role, api, notify),
      );
      act(() => result.current.setPermissions(desired));
      await act(async () => result.current.submit());
      expect(result.current.error?.code).toBe(code);
      expect(result.current.updated).toBeUndefined();
      expect(notify).not.toHaveBeenCalled();
      await act(async () => result.current.submit());
      expect(api.replacePermissions).toHaveBeenCalledTimes(1);
    },
  );
});

describe('baseline review and scope/session isolation', () => {
  it('does not silently rebase a dirty draft onto newer catalog props', async () => {
    const api = adapter();
    const { result, rerender } = renderHook(
      ({ selected }) => useEditRolePermissions(selected, api),
      { initialProps: { selected: role } },
    );
    act(() => result.current.setPermissions(desired));
    rerender({ selected: { ...role, version: 2, permissions: [] } });
    expect(result.current.permissions).toEqual(desired);
    expect(result.current.requiresReload).toBe(true);
    await act(async () => result.current.submit());
    expect(api.replacePermissions).not.toHaveBeenCalled();
  });
  it('acknowledges a delayed edit without discarding newer catalog review, then rebases after a fresh read', async () => {
    const api = adapter();
    const pending = deferred<ServerRole>();
    const acknowledged = { ...role, permissions: desired, version: 2 };
    const newer: ServerRole = {
      ...role,
      permissions: ['view_channels'],
      version: 3,
    };
    const nextAcknowledged = { ...acknowledged, version: 4 };
    vi.mocked(api.replacePermissions)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(nextAcknowledged);
    vi.mocked(api.list)
      .mockResolvedValueOnce({ roles: [role], nextCursor: null })
      .mockResolvedValueOnce({ roles: [newer], nextCursor: null });
    const notify = vi.fn();
    const { result, rerender } = renderHook(
      ({ selected }) => {
        const catalog = useRoleCatalog(serverId, api);
        const edit = useEditRolePermissions(selected, api, notify);
        return { catalog, edit };
      },
      { initialProps: { selected: role } },
    );
    await waitFor(() => expect(result.current.catalog.loaded).toBe(true));
    act(() => result.current.edit.setPermissions(desired));
    act(() => {
      void result.current.edit.submit();
    });
    rerender({ selected: newer });
    expect(result.current.edit.busy).toBe(true);
    expect(result.current.edit.requiresReload).toBe(true);
    await act(async () => pending.resolve(acknowledged));
    expect(result.current.edit.updated).toEqual(acknowledged);
    expect(notify).toHaveBeenCalledExactlyOnceWith(acknowledged);
    expect(result.current.edit.permissions).toEqual(desired);
    expect(result.current.edit.requiresReload).toBe(true);
    await act(async () => result.current.edit.submit());
    expect(api.replacePermissions).toHaveBeenCalledTimes(1);

    await act(async () => result.current.catalog.refresh());
    expect(result.current.catalog.error).toBeUndefined();
    expect(result.current.catalog.roles).toEqual([newer]);
    expect(result.current.edit.requiresReload).toBe(true);
    act(() =>
      result.current.edit.resetFromRole(result.current.catalog.roles[0]),
    );
    expect(result.current.edit.permissions).toEqual(newer.permissions);
    expect(result.current.edit.requiresReload).toBe(false);
    expect(api.replacePermissions).toHaveBeenCalledTimes(1);
    act(() => result.current.edit.setPermissions(desired));
    await act(async () => result.current.edit.submit());
    expect(api.replacePermissions).toHaveBeenNthCalledWith(
      2,
      serverId,
      role.id,
      { permissions: desired, version: newer.version },
      expect.any(AbortSignal),
    );
    expect(result.current.edit.updated).toEqual(nextAcknowledged);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenNthCalledWith(2, nextAcknowledged);
  });
  it('blocks another PUT after a newer catalog observation even if the person changes the acknowledged draft', async () => {
    const api = adapter();
    const pending = deferred<ServerRole>();
    const acknowledged = { ...role, permissions: desired, version: 2 };
    vi.mocked(api.replacePermissions)
      .mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce(new RoleError('version_conflict'));
    const notify = vi.fn();
    const { result, rerender } = renderHook(
      ({ selected }) => useEditRolePermissions(selected, api, notify),
      { initialProps: { selected: role } },
    );
    act(() => result.current.setPermissions(desired));
    act(() => {
      void result.current.submit();
    });
    rerender({
      selected: { ...role, permissions: ['view_channels'], version: 3 },
    });
    await act(async () => pending.resolve(acknowledged));
    expect(result.current.updated).toEqual(acknowledged);
    expect(notify).toHaveBeenCalledExactlyOnceWith(acknowledged);
    act(() => result.current.setPermissions([]));
    await act(async () => result.current.submit());
    expect(api.replacePermissions).toHaveBeenCalledTimes(1);
    expect(result.current.requiresReload).toBe(true);
  });
  it('clears pending review when the acknowledgement covers the same observed catalog revision', async () => {
    const api = adapter();
    const pending = deferred<ServerRole>();
    const acknowledged = { ...role, permissions: desired, version: 2 };
    const nextAcknowledged = { ...acknowledged, permissions: [], version: 3 };
    vi.mocked(api.replacePermissions)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(nextAcknowledged);
    const notify = vi.fn();
    const { result, rerender } = renderHook(
      ({ selected }) => useEditRolePermissions(selected, api, notify),
      { initialProps: { selected: role } },
    );
    act(() => result.current.setPermissions(desired));
    act(() => {
      void result.current.submit();
    });
    rerender({ selected: acknowledged });
    expect(result.current.busy).toBe(true);
    expect(notify).not.toHaveBeenCalled();
    await act(async () => pending.resolve(acknowledged));
    expect(result.current.updated).toEqual(acknowledged);
    expect(result.current.permissions).toEqual(desired);
    expect(result.current.requiresReload).toBe(false);
    expect(notify).toHaveBeenCalledExactlyOnceWith(acknowledged);
    act(() => result.current.setPermissions([]));
    await act(async () => result.current.submit());
    expect(api.replacePermissions).toHaveBeenNthCalledWith(
      2,
      serverId,
      role.id,
      { permissions: [], version: acknowledged.version },
      expect.any(AbortSignal),
    );
    expect(result.current.updated).toEqual(nextAcknowledged);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenNthCalledWith(2, nextAcknowledged);
  });
  it('ignores older supplied/reset snapshots after acknowledging a newer edit', async () => {
    const api = adapter();
    const { result, rerender } = renderHook(
      ({ selected }) => useEditRolePermissions(selected, api),
      { initialProps: { selected: role } },
    );
    act(() => result.current.setPermissions(desired));
    await act(async () => result.current.submit());
    rerender({ selected: { ...role } });
    act(() => result.current.resetFromRole(role));
    expect(result.current.updated).toEqual(updated);
    expect(result.current.permissions).toEqual(desired);
    expect(result.current.requiresReload).toBe(false);
    await act(async () => result.current.submit());
    expect(api.replacePermissions).toHaveBeenLastCalledWith(
      serverId,
      role.id,
      { permissions: desired, version: 9 },
      expect.any(AbortSignal),
    );
  });
  it('rejects foreign role/server rebases and resets only the current draft', () => {
    const api = adapter();
    const { result } = renderHook(() => useEditRolePermissions(role, api));
    act(() => result.current.setPermissions(desired));
    act(() => {
      result.current.resetFromRole(secondRole);
      result.current.resetFromRole({ ...role, serverId: otherServerId });
    });
    expect(result.current.permissions).toEqual(desired);
    act(() => result.current.resetFromRole(role));
    expect(result.current.permissions).toEqual(role.permissions);
  });
  it('cannot reset an active dispatched write or unlock a duplicate', async () => {
    const api = adapter();
    const pending = deferred<ServerRole>();
    vi.mocked(api.replacePermissions).mockReturnValueOnce(pending.promise);
    const { result } = renderHook(() => useEditRolePermissions(role, api));
    act(() => result.current.setPermissions(desired));
    act(() => {
      void result.current.submit();
      result.current.resetFromRole({ ...role, version: 5, permissions: [] });
      void result.current.submit();
    });
    expect(result.current.busy).toBe(true);
    expect(result.current.permissions).toEqual(desired);
    expect(api.replacePermissions).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(updated));
    expect(result.current.updated).toEqual(updated);
  });
  it.each(['role', 'server', 'adapter', 'missing-role'] as const)(
    'retires %s transitions and ignores late old success or failure',
    async (transition) => {
      for (const fails of [false, true]) {
        const api = adapter();
        const nextApi = adapter();
        const pending = deferred<ServerRole>();
        vi.mocked(api.replacePermissions).mockReturnValueOnce(pending.promise);
        const notify = vi.fn();
        const { result, rerender, unmount } = renderHook(
          ({
            selected,
            transport,
          }: {
            selected: ServerRole | undefined;
            transport: RolesAdapter;
          }) => useEditRolePermissions(selected, transport, notify),
          {
            initialProps: {
              selected: role as ServerRole | undefined,
              transport: api,
            },
          },
        );
        act(() => result.current.setPermissions(desired));
        const oldSubmit = result.current.submit;
        act(() => {
          void oldSubmit();
        });
        const abort = vi.mocked(api.replacePermissions).mock.calls[0][3];
        const selected =
          transition === 'role'
            ? secondRole
            : transition === 'server'
              ? { ...role, serverId: otherServerId }
              : transition === 'missing-role'
                ? undefined
                : role;
        rerender({
          selected,
          transport: transition === 'adapter' ? nextApi : api,
        });
        expect(abort.aborted).toBe(true);
        await act(async () => {
          if (fails) pending.reject(new RoleError('update_uncertain'));
          else pending.resolve(updated);
          await oldSubmit();
        });
        expect(result.current.updated).toBeUndefined();
        expect(result.current.permissions).toEqual(selected?.permissions ?? []);
        expect(result.current.requiresReload).toBe(false);
        expect(notify).not.toHaveBeenCalled();
        expect(api.replacePermissions).toHaveBeenCalledTimes(1);
        expect(nextApi.replacePermissions).not.toHaveBeenCalled();
        unmount();
      }
    },
  );
  it.each(['logout', 'login', 'user'] as const)(
    'isolates %s from a late dispatched write',
    async (transition) => {
      const api = adapter();
      const pending = deferred<ServerRole>();
      vi.mocked(api.replacePermissions).mockReturnValueOnce(pending.promise);
      const notify = vi.fn();
      const { result } = renderHook(() =>
        useEditRolePermissions(role, api, notify),
      );
      act(() => result.current.setPermissions(desired));
      act(() => {
        void result.current.submit();
      });
      act(() => {
        if (transition === 'logout') clearActiveSession();
        else
          setActiveSession({
            ...session,
            identity: {
              ...session.identity,
              ...(transition === 'login'
                ? { sessionId: 'replacement-login' }
                : { userId: 'replacement-user' }),
            },
          });
      });
      expect(vi.mocked(api.replacePermissions).mock.calls[0][3].aborted).toBe(
        true,
      );
      await act(async () => pending.resolve(updated));
      expect(result.current.updated).toBeUndefined();
      expect(notify).not.toHaveBeenCalled();
      if (transition !== 'logout')
        expect(result.current.permissions).toEqual(role.permissions);
    },
  );
  it('keeps a same-login dirty draft and active write on token renewal; next action sees the latest token', async () => {
    const api = adapter();
    const pending = deferred<ServerRole>();
    const tokens: (string | undefined)[] = [];
    vi.mocked(api.replacePermissions).mockImplementation(async () => {
      tokens.push(getActiveSession()?.accessToken);
      return tokens.length === 1 ? pending.promise : updated;
    });
    const { result } = renderHook(() => useEditRolePermissions(role, api));
    act(() => result.current.setPermissions(desired));
    act(() => {
      void result.current.submit();
      setActiveSession({ ...session, accessToken: 'renewed-edit-token' });
    });
    expect(result.current.permissions).toEqual(desired);
    expect(vi.mocked(api.replacePermissions).mock.calls[0][3].aborted).toBe(
      false,
    );
    await act(async () => pending.resolve(updated));
    await act(async () => result.current.submit());
    expect(tokens).toEqual([session.accessToken, 'renewed-edit-token']);
  });
  it('aborts on unmount and never notifies for late mutation completion', async () => {
    const api = adapter();
    const pending = deferred<ServerRole>();
    vi.mocked(api.replacePermissions).mockReturnValueOnce(pending.promise);
    const notify = vi.fn();
    const { result, unmount } = renderHook(() =>
      useEditRolePermissions(role, api, notify),
    );
    act(() => result.current.setPermissions(desired));
    act(() => {
      void result.current.submit();
    });
    unmount();
    expect(vi.mocked(api.replacePermissions).mock.calls[0][3].aborted).toBe(
      true,
    );
    await act(async () => pending.resolve(updated));
    expect(notify).not.toHaveBeenCalled();
  });
  it('ignores a retired callback failure after a role switch', async () => {
    const api = adapter();
    const refresh = deferred<void>();
    const { result, rerender } = renderHook(
      ({ selected }) =>
        useEditRolePermissions(selected, api, () => refresh.promise),
      { initialProps: { selected: role } },
    );
    act(() => result.current.setPermissions(desired));
    act(() => {
      void result.current.submit();
    });
    await waitFor(() => expect(result.current.updated).toEqual(updated));
    rerender({ selected: secondRole });
    await act(async () => refresh.reject(new Error('private late refresh')));
    expect(result.current.refreshError).toBeUndefined();
    expect(result.current.updated).toBeUndefined();
  });
});

describe('catalog refresh composition', () => {
  it('does not unlock a conflict when a catalog refresh resolves with read failure', async () => {
    const api = adapter();
    vi.mocked(api.replacePermissions).mockRejectedValueOnce(
      new RoleError('version_conflict'),
    );
    vi.mocked(api.list)
      .mockResolvedValueOnce({ roles: [role], nextCursor: null })
      .mockRejectedValueOnce(new RoleError('network_error'))
      .mockResolvedValueOnce({
        roles: [{ ...role, version: 4 }],
        nextCursor: null,
      });
    const { result } = renderHook(() => {
      const catalog = useRoleCatalog(serverId, api);
      const edit = useEditRolePermissions(role, api);
      return { catalog, edit };
    });
    await waitFor(() => expect(result.current.catalog.loaded).toBe(true));
    act(() => result.current.edit.setPermissions(desired));
    await act(async () => result.current.edit.submit());
    await act(async () => result.current.catalog.refresh());
    expect(result.current.catalog.error?.code).toBe('network_error');
    expect(result.current.edit.requiresReload).toBe(true);
    await act(async () => result.current.edit.submit());
    expect(api.replacePermissions).toHaveBeenCalledTimes(1);
    await act(async () => result.current.catalog.refresh());
    expect(result.current.catalog.error).toBeUndefined();
    expect(result.current.edit.requiresReload).toBe(true);
    act(() =>
      result.current.edit.resetFromRole(result.current.catalog.roles[0]),
    );
    act(() => result.current.edit.setPermissions(desired));
    await act(async () => result.current.edit.submit());
    expect(api.replacePermissions).toHaveBeenLastCalledWith(
      serverId,
      role.id,
      { permissions: desired, version: 4 },
      expect.any(AbortSignal),
    );
  });
  it('supersedes an older in-flight catalog read after an acknowledged edit', async () => {
    const api = adapter();
    const old = deferred<RolePage>();
    vi.mocked(api.list)
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({ roles: [updated], nextCursor: null });
    const { result } = renderHook(() => {
      const catalog = useRoleCatalog(serverId, api);
      const edit = useEditRolePermissions(role, api, () => catalog.refresh());
      return { catalog, edit };
    });
    act(() => result.current.edit.setPermissions(desired));
    await act(async () => result.current.edit.submit());
    expect(result.current.edit.updated).toEqual(updated);
    expect(result.current.catalog.roles).toEqual([updated]);
    expect(vi.mocked(api.list).mock.calls[0][2].aborted).toBe(true);
    await act(async () => old.resolve({ roles: [role], nextCursor: null }));
    expect(result.current.catalog.roles).toEqual([updated]);
    expect(api.replacePermissions).toHaveBeenCalledTimes(1);
  });
  it('keeps catalog read failure separate when refresh resolves and requires a real read before consumer rebase', async () => {
    const api = adapter();
    vi.mocked(api.list)
      .mockResolvedValueOnce({ roles: [role], nextCursor: null })
      .mockRejectedValueOnce(new RoleError('network_error'));
    const { result } = renderHook(() => {
      const catalog = useRoleCatalog(serverId, api);
      const edit = useEditRolePermissions(role, api, () => catalog.refresh());
      return { catalog, edit };
    });
    await waitFor(() => expect(result.current.catalog.loaded).toBe(true));
    act(() => result.current.edit.setPermissions(desired));
    await act(async () => result.current.edit.submit());
    expect(result.current.edit.updated).toEqual(updated);
    expect(result.current.edit.refreshError).toBeUndefined();
    expect(result.current.catalog.error?.code).toBe('network_error');
    expect(api.replacePermissions).toHaveBeenCalledTimes(1);
  });
  it('retains a selected role beyond page one after refresh until explicit loadMore finds it', async () => {
    const api = adapter();
    const selected = { ...secondRole, version: 2 };
    const acknowledged = { ...selected, permissions: desired, version: 3 };
    vi.mocked(api.replacePermissions).mockResolvedValue(acknowledged);
    vi.mocked(api.list)
      .mockResolvedValueOnce({ roles: [role], nextCursor: role.id })
      .mockResolvedValueOnce({ roles: [selected], nextCursor: null })
      .mockResolvedValueOnce({ roles: [role], nextCursor: role.id })
      .mockResolvedValueOnce({ roles: [acknowledged], nextCursor: null });
    const { result } = renderHook(() => {
      const catalog = useRoleCatalog(serverId, api);
      const edit = useEditRolePermissions(selected, api, () =>
        catalog.refresh(),
      );
      return { catalog, edit };
    });
    await waitFor(() => expect(result.current.catalog.loaded).toBe(true));
    await act(async () => result.current.catalog.loadMore());
    act(() => result.current.edit.setPermissions(desired));
    await act(async () => result.current.edit.submit());
    expect(result.current.catalog.roles).toEqual([role]);
    expect(result.current.catalog.hasMore).toBe(true);
    expect(result.current.edit.updated).toEqual(acknowledged);
    expect(result.current.edit.requiresReload).toBe(false);
    await act(async () => result.current.catalog.loadMore());
    expect(result.current.catalog.roles).toEqual([role, acknowledged]);
  });
});
