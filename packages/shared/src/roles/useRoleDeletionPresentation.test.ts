import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { useCreateRole, useRoleCatalog } from './hooks';
import { RoleError, type RolesAdapter } from './roles';
import { useRoleDeletionPresentation } from './useRoleDeletionPresentation';
import {
  deferred,
  otherServerId,
  role,
  secondRole,
  serverId,
  session,
} from './testFixtures';

function service() {
  return {
    list: vi
      .fn<RolesAdapter['list']>()
      .mockResolvedValue({ roles: [role], nextCursor: null }),
    create: vi.fn<RolesAdapter['create']>().mockResolvedValue(secondRole),
    delete: vi.fn<RolesAdapter['delete']>().mockResolvedValue(undefined),
    selectDefault: vi
      .fn<RolesAdapter['selectDefault']>()
      .mockResolvedValue(role),
    replacePermissions: vi
      .fn<RolesAdapter['replacePermissions']>()
      .mockResolvedValue(role),
  } satisfies RolesAdapter;
}

async function open(api = service()) {
  const hook = renderHook(
    ({ id, adapter }) => {
      const catalog = useRoleCatalog(id, adapter);
      const creation = useCreateRole(id, adapter, () => catalog.refresh());
      return {
        catalog,
        creation,
        presentation: useRoleDeletionPresentation(
          id,
          adapter,
          catalog,
          creation,
        ),
      };
    },
    { initialProps: { id: serverId, adapter: api } },
  );
  await waitFor(() => expect(hook.result.current.catalog.loaded).toBe(true));
  return { ...hook, api };
}
type Opened = Awaited<ReturnType<typeof open>>;
async function submit(view: Opened, target = role) {
  act(() => view.result.current.presentation.select(target));
  act(() => view.result.current.presentation.edit(target.name));
  act(() => view.result.current.presentation.confirm());
  await waitFor(() =>
    expect(view.result.current.presentation.deletion.busy).toBe(false),
  );
}
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

describe('role deletion presentation', () => {
  it.each(['forbidden', 'deletion_uncertain'] as const)(
    'requires fresh name entry after %s without erasing uncertainty',
    async (code) => {
      const api = service();
      api.delete.mockRejectedValueOnce(new RoleError(code));
      const view = await open(api);
      await submit(view);
      expect(view.result.current.presentation.confirmation).toBe('');
      act(() => view.result.current.presentation.edit(role.name));
      expect(view.result.current.presentation.confirmation).toBe(role.name);
      expect(view.result.current.presentation.deletion.error).toBeUndefined();
      if (code === 'deletion_uncertain') {
        act(() => view.result.current.presentation.confirm());
        expect(api.delete).toHaveBeenCalledTimes(1);
        expect(view.result.current.presentation.deletion.uncertain).toBe(true);
        act(() => view.result.current.presentation.acknowledge(true));
      }
      act(() => {
        view.result.current.presentation.confirm();
        view.result.current.presentation.confirm();
      });
      await waitFor(() =>
        expect(view.result.current.presentation.deletion.busy).toBe(false),
      );
      expect(api.delete).toHaveBeenCalledTimes(2);
    },
  );

  it.each(['version_conflict', 'default_role'] as const)(
    'retires created tail snapshots after %s until a fresh page observes the UUID',
    async (code) => {
      const view = await open();
      act(() => view.result.current.creation.setName(secondRole.name));
      await act(async () => view.result.current.creation.submit());
      view.api.delete.mockRejectedValueOnce(new RoleError(code));
      view.api.list.mockRejectedValueOnce(new RoleError('network_error'));
      await submit(view, secondRole);
      expect(view.result.current.presentation.intent).toBeUndefined();
      expect(view.result.current.presentation.roles).not.toContainEqual(
        secondRole,
      );
      act(() => view.result.current.presentation.select(secondRole));
      expect(view.result.current.presentation.intent).toBeUndefined();
      view.api.list.mockResolvedValueOnce({
        roles: [role],
        nextCursor: 'later',
      });
      await act(async () => view.result.current.catalog.refresh());
      expect(view.result.current.presentation.freshCatalogRequired).toBe(false);
      act(() => view.result.current.presentation.select(secondRole));
      expect(view.result.current.presentation.intent).toBeUndefined();
      const fresh = { ...secondRole, version: 9 };
      view.api.list.mockResolvedValueOnce({ roles: [fresh], nextCursor: null });
      await act(async () => view.result.current.catalog.loadMore());
      await submit(view, secondRole);
      expect(view.api.delete).toHaveBeenLastCalledWith(
        serverId,
        { roleId: secondRole.id, version: 9 },
        expect.any(AbortSignal),
      );
      expect(view.api.delete).toHaveBeenCalledTimes(2);
    },
  );

  it.each(['version_conflict', 'default_role'] as const)(
    'protects a later-page current default after %s and leaves other fresh rows usable',
    async (code) => {
      const view = await open();
      act(() => view.result.current.creation.setName(secondRole.name));
      await act(async () => view.result.current.creation.submit());
      view.api.delete.mockRejectedValueOnce(new RoleError(code));
      view.api.list.mockResolvedValueOnce({
        roles: [role],
        nextCursor: 'later',
      });
      await submit(view, secondRole);
      expect(view.result.current.presentation.deletion.deleted).toBeUndefined();
      view.api.list.mockResolvedValueOnce({
        roles: [{ ...secondRole, version: 4, isDefault: true }],
        nextCursor: null,
      });
      await act(async () => view.result.current.catalog.loadMore());
      act(() => view.result.current.presentation.select(secondRole));
      expect(view.result.current.presentation.intent).toBeUndefined();
      act(() => view.result.current.presentation.select(role));
      expect(view.result.current.presentation.intent?.id).toBe(role.id);
      expect(view.api.delete).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps DELETE expiry terminal through cancel, edit and renewal; replacement scope recovers', async () => {
    const api = service();
    api.delete.mockRejectedValueOnce(new RoleError('session_expired'));
    const view = await open(api);
    await submit(view);
    act(() => {
      view.result.current.presentation.cancel();
      view.result.current.presentation.edit(role.name);
      view.result.current.presentation.select(role);
    });
    expect(view.result.current.presentation.roles).toEqual([]);
    expect(view.result.current.presentation.intent).toBeUndefined();
    act(() => setActiveSession({ ...session, accessToken: 'renewed' }));
    expect(view.result.current.presentation.accessError?.code).toBe(
      'session_expired',
    );
    view.rerender({ id: otherServerId, adapter: api });
    await waitFor(() =>
      expect(view.result.current.catalog.loading).toBe(false),
    );
    expect(view.result.current.presentation.accessError).toBeUndefined();
    expect(view.result.current.presentation.roles).toHaveLength(1);
  });

  it('filters successive acknowledged UUIDs through failed refresh and locks reconciliation', async () => {
    const view = await open();
    const refresh = deferred<never>();
    view.api.list.mockReturnValueOnce(refresh.promise);
    act(() => view.result.current.presentation.select(role));
    act(() => view.result.current.presentation.edit(role.name));
    act(() => view.result.current.presentation.confirm());
    await waitFor(() =>
      expect(view.result.current.presentation.deletion.deleted?.id).toBe(
        role.id,
      ),
    );
    expect(view.result.current.presentation.roles).toEqual([]);
    expect(view.result.current.presentation.deletion.busy).toBe(true);
    await act(async () => refresh.reject(new RoleError('network_error')));
    expect(view.result.current.presentation.deletion.deleted?.id).toBe(role.id);
    expect(view.result.current.presentation.roles).toEqual([]);
  });
});
