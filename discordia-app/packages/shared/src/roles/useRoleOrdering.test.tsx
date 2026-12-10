import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import type { RoleOrderAuthority } from './roleOrdering';
import { RoleError, type RolesAdapter } from './roles';
import { deferred, role, secondRole, serverId, session } from './testFixtures';
import { useRoleOrdering } from './useRoleOrdering';

const authority: RoleOrderAuthority = {
  ready: true,
  canManageRoles: true,
  isOwner: true,
  isAdministrator: false,
  strongestAssignedPosition: null,
  effectivePermissions: [],
};

function adapter(): RolesAdapter {
  return {
    list: vi.fn(async () => ({
      roles: [role, secondRole],
      accessVersion: '7',
      nextCursor: null,
    })),
    create: vi.fn(async () => role),
    selectDefault: vi.fn(async () => secondRole),
    replacePermissions: vi.fn(async () => role),
    reorder: vi.fn(async () => ({ role, accessVersion: '8' })),
    delete: vi.fn(async () => undefined),
  };
}

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

const thirdRole = {
  ...role,
  id: '44444444-4444-4444-8444-444444444444',
  name: 'Tercero',
  hierarchyPosition: 3,
};

function setup(api = adapter(), initialRoles = [role, secondRole]) {
  const refreshCatalog = vi.fn(async () => undefined);
  const refreshAuthority = vi.fn(async () => undefined);
  const hook = renderHook(
    ({ scope, roles }: { scope: string; roles?: typeof initialRoles }) =>
      useRoleOrdering({
        serverId: scope,
        adapter: api,
        roles: roles ?? initialRoles,
        catalogComplete: true,
        accessVersion: '7',
        authority,
        refreshCatalog,
        refreshAuthority,
      }),
    {
      initialProps: { scope: serverId } as {
        scope: string;
        roles?: typeof initialRoles;
      },
    },
  );
  return { api, refreshCatalog, refreshAuthority, ...hook };
}

describe('shared role-order command state', () => {
  it('requires confirmation, sends once, and reconciles only after acknowledgement', async () => {
    const view = setup();
    const pending = deferred<{ role: typeof role; accessVersion: string }>();
    vi.mocked(view.api.reorder!).mockReturnValue(pending.promise);
    act(() => view.result.current.request(role.id, 'down'));
    expect(view.result.current.intent).toMatchObject({
      roleId: role.id,
      beforeRoleId: null,
    });
    let command!: Promise<void>;
    act(() => {
      command = view.result.current.confirm();
      void view.result.current.confirm();
    });
    expect(view.api.reorder).toHaveBeenCalledExactlyOnceWith(
      serverId,
      { roleId: role.id, beforeRoleId: null, accessVersion: '7' },
      expect.any(AbortSignal),
    );
    expect(view.refreshCatalog).not.toHaveBeenCalled();
    await act(async () => {
      pending.resolve({ role, accessVersion: '8' });
      await command;
    });
    expect(view.refreshCatalog).toHaveBeenCalledOnce();
    expect(view.refreshAuthority).toHaveBeenCalledOnce();
    expect(view.result.current.status).toContain('confirmó');
    expect(view.result.current.pending).toBe(false);
  });

  it('cancels a proposal without dispatching', () => {
    const view = setup();
    act(() => view.result.current.request(role.id, 'down'));
    act(() => view.result.current.cancel());
    expect(view.api.reorder).not.toHaveBeenCalled();
    expect(view.result.current.intent).toBeUndefined();
    expect(view.result.current.settledRoleId).toBe(role.id);
  });

  it.each([
    ['version_conflict', false],
    ['reorder_uncertain', true],
  ] as const)('reconciles %s without replay', async (code, uncertain) => {
    const view = setup();
    vi.mocked(view.api.reorder!).mockRejectedValue(new RoleError(code));
    act(() => view.result.current.request(role.id, 'down'));
    await act(async () => view.result.current.confirm());
    expect(view.api.reorder).toHaveBeenCalledTimes(1);
    expect(view.refreshCatalog).toHaveBeenCalledOnce();
    expect(view.refreshAuthority).toHaveBeenCalledOnce();
    expect(view.result.current.error?.code).toBe(code);
    expect(view.result.current.uncertain).toBe(uncertain);
  });

  it('refreshes authority after an authoritative denial and does not retry', async () => {
    const view = setup();
    vi.mocked(view.api.reorder!).mockRejectedValue(new RoleError('forbidden'));
    act(() => view.result.current.request(role.id, 'down'));
    await act(async () => view.result.current.confirm());
    expect(view.api.reorder).toHaveBeenCalledTimes(1);
    expect(view.refreshCatalog).not.toHaveBeenCalled();
    expect(view.refreshAuthority).toHaveBeenCalledOnce();
    expect(view.result.current.error?.code).toBe('forbidden');
  });

  it('retires a pending command when server scope changes', async () => {
    const view = setup();
    const pending = deferred<{ role: typeof role; accessVersion: string }>();
    vi.mocked(view.api.reorder!).mockReturnValue(pending.promise);
    act(() => view.result.current.request(role.id, 'down'));
    let command!: Promise<void>;
    act(() => {
      command = view.result.current.confirm();
    });
    view.rerender({ scope: '99999999-9999-4999-8999-999999999999' });
    await act(async () => {
      pending.resolve({ role, accessVersion: '8' });
      await command;
    });
    expect(view.result.current.pending).toBe(false);
    expect(view.result.current.status).toBeUndefined();
    expect(view.refreshCatalog).not.toHaveBeenCalled();
  });

  it('sends a move across several roles as one confirmed command', async () => {
    const view = setup(adapter(), [role, secondRole, thirdRole]);
    expect(
      view.result.current.moveAvailability(thirdRole.id, secondRole.id)
        .proposal,
    ).toBeDefined();
    act(() => view.result.current.requestMove(thirdRole.id, role.id));
    expect(view.result.current.intent).toMatchObject({
      roleId: thirdRole.id,
      beforeRoleId: role.id,
      direction: 'up',
    });
    expect(view.result.current.pending).toBe(true);
    await act(() => view.result.current.confirm());
    expect(view.api.reorder).toHaveBeenCalledExactlyOnceWith(
      serverId,
      { roleId: thirdRole.id, beforeRoleId: role.id, accessVersion: '7' },
      expect.any(AbortSignal),
    );
    expect(view.result.current.pending).toBe(false);
  });

  it('ignores a move that goes nowhere and refuses a stale proposal', async () => {
    const view = setup(adapter(), [role, secondRole, thirdRole]);
    act(() => view.result.current.requestMove(role.id, secondRole.id));
    expect(view.result.current.intent).toBeUndefined();
    act(() => view.result.current.requestMove(role.id, null));
    expect(view.result.current.intent).toBeDefined();
    view.rerender({
      scope: serverId,
      roles: [role, secondRole, { ...thirdRole, name: 'Renombrado' }],
    });
    await act(() => view.result.current.confirm());
    expect(view.api.reorder).not.toHaveBeenCalled();
    expect(view.result.current.error?.code).toBe('version_conflict');
  });
});
