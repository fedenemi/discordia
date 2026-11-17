import { describe, expect, it, vi } from 'vitest';
import {
  RoleError,
  setActiveSession,
  type RolePermission,
  type RoleMembersAdapter,
  type RolesAdapter,
  type ServerRole,
} from '@discordia/shared';
import { ROLE_PERMISSION_VALUES } from '../packages/shared/src/roles/roles';
import {
  deferred,
  otherServerId,
  role,
  secondRole,
  serverId,
  session,
} from '../packages/shared/src/roles/testFixtures';

// Test-only contract: both real platform panels exercise the same Shared hooks.
// This module adds no production API or implementation of the permission editor.
export const editableRole: ServerRole = {
  ...role,
  name: 'Moderación',
  version: 7,
  permissions: ['send_messages', 'view_channels'],
};
export const otherRole: ServerRole = {
  ...secondRole,
  name: editableRole.name,
  hierarchyPosition: 9,
  version: 3,
  permissions: ['connect_voice'],
};
export const savedRole: ServerRole = {
  ...editableRole,
  version: 8,
  permissions: ['manage_messages', 'view_channels'],
};

export type EditableRolePermission = (typeof ROLE_PERMISSION_VALUES)[number];

// Accept common Spanish translations without making the wording a business rule.
export const permissionLabels: Record<EditableRolePermission, RegExp> = {
  administrator: /administrador|administración/i,
  add_reactions: /reaccionar.*mensajes/i,
  ban_members: /(?:banear|bloquear|expulsar|prohibir).*miembros/i,
  connect_voice: /conectar.*voz/i,
  create_invites: /crear.*invitaciones/i,
  manage_channels: /(?:administrar|gestionar|manejar).*canales/i,
  manage_emojis: /(?:administrar|gestionar|manejar).*emojis/i,
  manage_messages: /(?:administrar|gestionar|manejar).*mensajes/i,
  manage_roles: /(?:administrar|gestionar|manejar).*roles/i,
  mention_everyone: /mencionar.*roles.*todos/i,
  send_messages: /enviar.*mensajes/i,
  speak: /hablar/i,
  view_channels: /ver.*canales/i,
};

type RolePanelAdapter = RolesAdapter & RoleMembersAdapter;

export function permissionService(
  roles: readonly ServerRole[] = [editableRole, otherRole],
) {
  return {
    list: vi
      .fn<RolesAdapter['list']>()
      .mockResolvedValue({ roles, nextCursor: null }),
    create: vi.fn<RolesAdapter['create']>().mockResolvedValue(otherRole),
    selectDefault: vi
      .fn<RolesAdapter['selectDefault']>()
      .mockResolvedValue(editableRole),
    delete: vi.fn<RolesAdapter['delete']>().mockResolvedValue(undefined),
    replacePermissions: vi
      .fn<RolesAdapter['replacePermissions']>()
      .mockImplementation(
        async (requestedServerId, requestedRoleId, input) => ({
          ...(roles.find((candidate) => candidate.id === requestedRoleId) ??
            editableRole),
          id: requestedRoleId,
          serverId: requestedServerId,
          permissions: [...input.permissions],
          version: input.version + 1,
        }),
      ),
    listMembers: vi
      .fn<RoleMembersAdapter['listMembers']>()
      .mockResolvedValue({ members: [], nextCursor: null }),
  } satisfies RolePanelAdapter;
}
export type PermissionService = ReturnType<typeof permissionService>;

/** Each driver binds native or DOM controls; it never simulates editor behavior. */
export type PermissionEditorDriver = {
  click: (label: string | RegExp) => Promise<void>;
  select: (index?: number) => Promise<void>;
  toggle: (permission: EditableRolePermission) => Promise<void>;
  checked: (permission: EditableRolePermission) => boolean;
  disabled: (label: string | RegExp) => boolean;
  checkboxCount: () => number;
  has: (text: string | RegExp) => boolean;
  editorVisible: () => boolean;
  savedVisible: () => boolean;
  savedText: () => string;
  editLabels: () => string[];
  setName: (name: string) => Promise<void>;
  dismiss: () => Promise<void>;
  submitTwice: () => Promise<void>;
  replace: (id: string, adapter: RolePanelAdapter) => Promise<void>;
  settle: (action: () => void) => Promise<void>;
};
export type OpenPermissionEditor = (
  api: PermissionService,
) => Promise<PermissionEditorDriver>;

const save = 'Guardar permisos';
const rebase = 'Usar permisos guardados';
const discard = /descartar cambios/i;

function expectDraft(
  ui: PermissionEditorDriver,
  permissions: readonly RolePermission[],
) {
  for (const permission of ROLE_PERMISSION_VALUES) {
    expect(ui.checked(permission), permission).toBe(
      permissions.includes(permission),
    );
  }
}

async function draft(ui: PermissionEditorDriver) {
  await ui.toggle('send_messages');
  await ui.toggle('manage_messages');
}

async function expectSave(
  api: PermissionService,
  selected: ServerRole,
  permissions: readonly RolePermission[],
) {
  await vi.waitFor(() =>
    expect(api.replacePermissions).toHaveBeenCalledExactlyOnceWith(
      selected.serverId,
      selected.id,
      { permissions, version: selected.version },
      expect.any(AbortSignal),
    ),
  );
}

export function rolePermissionEditorContract(
  platform: string,
  open: OpenPermissionEditor,
) {
  describe(`${platform} role permission editor with real Shared hooks (DIS-180)`, () => {
    it.each([false, true])(
      'initializes all ten explicit grants, including default roles (default=%s)',
      async (isDefault) => {
        const api = permissionService([{ ...editableRole, isDefault }]);
        const ui = await open(api);
        await ui.select();
        expect(ui.checkboxCount()).toBe(10);
        expectDraft(ui, editableRole.permissions);
        expect(ui.has(/permisos explícitos|concesiones explícitas/i)).toBe(
          true,
        );
        expect(ui.disabled(save)).toBe(false);
        expect(api.replacePermissions).not.toHaveBeenCalled();
      },
    );

    it('replaces the complete set with the observed version, then displays authoritative grants and version', async () => {
      const api = permissionService();
      // Never synthesize a saved revision; Shared validates matching full grants.
      const confirmed = { ...savedRole, version: 12 };
      api.replacePermissions.mockResolvedValue(confirmed);
      api.list
        .mockResolvedValueOnce({ roles: [editableRole], nextCursor: null })
        .mockResolvedValue({ roles: [confirmed], nextCursor: null });
      const ui = await open(api);
      await ui.select();
      await draft(ui);
      await ui.click(save);
      await expectSave(api, editableRole, savedRole.permissions);
      expectDraft(ui, confirmed.permissions);
      expect(ui.savedText()).toMatch(/versión\s*:?\s*12/i);
      expect(ui.savedText()).toMatch(/guardad/i);
      expect(ui.savedText()).toMatch(/ver canales/i);
      expect(ui.savedText()).toMatch(permissionLabels.manage_messages);
      expect(api.list).toHaveBeenCalledTimes(2);
    });

    it.each(['empty', 'unchanged'] as const)(
      'sends a deliberate %s replacement',
      async (selection) => {
        const api = permissionService();
        const ui = await open(api);
        await ui.select();
        if (selection === 'empty') {
          for (const permission of editableRole.permissions)
            if (permission !== 'add_reactions') await ui.toggle(permission);
        }
        await ui.click(save);
        await expectSave(
          api,
          editableRole,
          selection === 'empty' ? [] : editableRole.permissions,
        );
      },
    );

    it('treats an acknowledgement with different grants as uncertain instead of showing saved state', async () => {
      const api = permissionService();
      api.replacePermissions.mockResolvedValueOnce({
        ...savedRole,
        permissions: [],
      });
      const ui = await open(api);
      await ui.select();
      await draft(ui);
      await ui.click(save);
      expect(ui.has(new RoleError('update_uncertain').message)).toBe(true);
      expectDraft(ui, savedRole.permissions);
      expect(ui.disabled(save)).toBe(true);
      expect(ui.disabled(rebase)).toBe(true);
      expect(ui.savedVisible()).toBe(false);
      expect(api.list).toHaveBeenCalledTimes(1);
    });

    it('shows a safe uncertain error without exposing an unexpected adapter exception', async () => {
      const api = permissionService();
      api.replacePermissions.mockRejectedValueOnce(
        new Error('private upstream exception'),
      );
      const ui = await open(api);
      await ui.select();
      await draft(ui);
      await ui.click(save);
      expect(ui.has(new RoleError('update_uncertain').message)).toBe(true);
      expect(ui.has(/private upstream exception/i)).toBe(false);
      expectDraft(ui, savedRole.permissions);
      expect(ui.disabled(save)).toBe(true);
    });

    it('locks duplicate submits, creation, role selection, checkboxes and dismissal while PUT is pending', async () => {
      const api = permissionService();
      const pending = deferred<ServerRole>();
      api.replacePermissions.mockReturnValueOnce(pending.promise);
      const ui = await open(api);
      await ui.select();
      await draft(ui);
      await ui.submitTwice();
      expect(api.replacePermissions).toHaveBeenCalledTimes(1);
      expect(ui.disabled(/guardando permisos/i)).toBe(true);
      expect(ui.disabled('Crear rol')).toBe(true);
      expect(ui.disabled('Cerrar roles')).toBe(true);
      expect(ui.disabled(/^Editar permisos/)).toBe(true);
      expect(ui.disabled(permissionLabels.view_channels)).toBe(true);
      await ui.dismiss();
      expect(ui.editorVisible()).toBe(true);
      expect(api.replacePermissions.mock.calls[0][3].aborted).toBe(false);
      await ui.settle(() => pending.resolve(savedRole));
      expect(ui.disabled('Cerrar roles')).toBe(false);
      expect(ui.savedText()).toMatch(/guardad/i);
    });

    it('prevents permission editing from interrupting a pending role creation', async () => {
      const api = permissionService();
      const pending = deferred<ServerRole>();
      api.create.mockReturnValueOnce(pending.promise);
      const ui = await open(api);
      await ui.select();
      await ui.setName('Nuevo rol');
      await ui.click('Crear rol');
      expect(ui.disabled(save)).toBe(true);
      expect(ui.disabled(/^Editar permisos/)).toBe(true);
      await ui.dismiss();
      expect(ui.editorVisible()).toBe(true);
      expect(api.replacePermissions).not.toHaveBeenCalled();
      await ui.settle(() => pending.resolve(otherRole));
    });

    it.each([
      'forbidden',
      'own_administrator_removal',
      'invalid_input',
    ] as const)(
      'shows Shared safe %s feedback and preserves the draft for an intentional retry',
      async (code) => {
        const api = permissionService();
        api.replacePermissions.mockRejectedValueOnce(new RoleError(code));
        const ui = await open(api);
        await ui.select();
        await draft(ui);
        await ui.click(save);
        expect(ui.has(new RoleError(code).message)).toBe(true);
        expectDraft(ui, savedRole.permissions);
        expect(ui.disabled(save)).toBe(false);
        expect(api.list).toHaveBeenCalledTimes(1);
        await ui.click(save);
        expect(api.replacePermissions).toHaveBeenCalledTimes(2);
      },
    );

    it('displays invalid observed-version field feedback without dispatch', async () => {
      // Fault injection at the adapter boundary exercises the real hook validator.
      const api = permissionService([{ ...editableRole, version: 0 }]);
      const ui = await open(api);
      await ui.select();
      await ui.click(save);
      expect(ui.has(/versión del rol no es válida/i)).toBe(true);
      expect(api.replacePermissions).not.toHaveBeenCalled();
    });

    it('displays invalid permission field feedback without dispatch', async () => {
      const api = permissionService([
        {
          ...editableRole,
          permissions: ['unknown_grant' as RolePermission],
        },
      ]);
      const ui = await open(api);
      await ui.select();
      expect(ui.has('Elegí permisos válidos para el rol.')).toBe(true);
      expect(api.replacePermissions).not.toHaveBeenCalled();
    });

    it('preserves removal of an administrator grant after the own-admin safeguard rejects it', async () => {
      const admin = {
        ...editableRole,
        permissions: ['administrator', 'view_channels'] as const,
      };
      const api = permissionService([admin]);
      api.replacePermissions.mockRejectedValueOnce(
        new RoleError('own_administrator_removal'),
      );
      const ui = await open(api);
      await ui.select();
      await ui.toggle('administrator');
      await ui.click(save);
      await expectSave(api, admin, ['view_channels']);
      expect(ui.has(new RoleError('own_administrator_removal').message)).toBe(
        true,
      );
      expectDraft(ui, ['view_channels']);
      expect(ui.disabled(save)).toBe(false);
    });

    it('keeps success and saved metadata separate from a failed catalog refresh', async () => {
      const api = permissionService();
      api.list
        .mockResolvedValueOnce({ roles: [editableRole], nextCursor: null })
        .mockRejectedValue(new RoleError('network_error'));
      const ui = await open(api);
      await ui.select();
      await draft(ui);
      await ui.click(save);
      expect(ui.savedText()).toMatch(/guardad/i);
      expect(ui.savedText()).toMatch(/versión\s*:?\s*8/i);
      expect(ui.has(new RoleError('network_error').message)).toBe(true);
      expectDraft(ui, savedRole.permissions);
      await ui.click('Consultar roles guardados');
      await ui.click('Cerrar roles');
      await ui.click('Roles');
      expect(ui.savedText()).toMatch(/versión\s*:?\s*8/i);
      expect(api.replacePermissions).toHaveBeenCalledTimes(1);
      expect(api.list).toHaveBeenCalledTimes(3);
    });

    it.each(['version_conflict', 'conflict', 'update_uncertain'] as const)(
      'requires a post-%s read and explicit rebase without replaying PUT',
      async (code) => {
        const api = permissionService();
        const freshRead = deferred<{
          roles: readonly ServerRole[];
          nextCursor: null;
        }>();
        const fresh = { ...savedRole, permissions: ['connect_voice'] as const };
        api.replacePermissions.mockRejectedValueOnce(new RoleError(code));
        api.list
          .mockResolvedValueOnce({
            roles: [editableRole, otherRole],
            nextCursor: null,
          })
          .mockReturnValueOnce(freshRead.promise);
        const ui = await open(api);
        await ui.select();
        await draft(ui);
        await ui.click(save);
        expect(ui.has(new RoleError(code).message)).toBe(true);
        expectDraft(ui, savedRole.permissions);
        expect(ui.disabled(save)).toBe(true);
        expect(ui.disabled(rebase)).toBe(true);
        expect(api.list).toHaveBeenCalledTimes(1);
        // Escape/native Back must not convert a cached baseline into recovery.
        await ui.dismiss();
        await ui.click('Roles');
        expect(ui.disabled(save)).toBe(true);
        expect(ui.disabled(rebase)).toBe(true);
        await ui.click('Consultar roles guardados');
        expect(ui.disabled(rebase)).toBe(true);
        expectDraft(ui, savedRole.permissions);
        await ui.settle(() =>
          freshRead.resolve({ roles: [fresh, otherRole], nextCursor: null }),
        );
        expectDraft(ui, savedRole.permissions);
        expect(ui.disabled(save)).toBe(true);
        expect(ui.disabled(rebase)).toBe(false);
        await ui.click(rebase);
        expectDraft(ui, fresh.permissions);
        expect(ui.disabled(save)).toBe(false);
        expect(api.replacePermissions).toHaveBeenCalledTimes(1);
        await ui.click(save);
        expect(api.replacePermissions.mock.calls[1][2]).toEqual({
          permissions: fresh.permissions,
          version: 8,
        });
      },
    );

    it.each(['version_conflict', 'conflict', 'update_uncertain'] as const)(
      'retains a ready-to-rebase %s draft across close/reopen without another read',
      async (code) => {
        const api = permissionService();
        const fresh = { ...savedRole, permissions: ['connect_voice'] as const };
        api.list
          .mockResolvedValueOnce({
            roles: [editableRole, otherRole],
            nextCursor: null,
          })
          .mockResolvedValueOnce({
            roles: [fresh, otherRole],
            nextCursor: null,
          });
        api.replacePermissions.mockRejectedValueOnce(new RoleError(code));
        const ui = await open(api);
        await ui.select();
        await draft(ui);
        await ui.click(save);
        await ui.click('Consultar roles guardados');
        expect(ui.disabled(rebase)).toBe(false);
        await ui.dismiss();
        expect(ui.editorVisible()).toBe(false);
        await ui.click('Roles');
        expectDraft(ui, savedRole.permissions);
        expect(ui.disabled(save)).toBe(true);
        expect(ui.disabled(rebase)).toBe(false);
        expect(api.list).toHaveBeenCalledTimes(2);
        expect(api.replacePermissions).toHaveBeenCalledTimes(1);
        await ui.click(rebase);
        expectDraft(ui, fresh.permissions);
        expect(ui.disabled(save)).toBe(false);
        await ui.click(save);
        expect(api.replacePermissions.mock.calls[1][2]).toEqual({
          permissions: fresh.permissions,
          version: fresh.version,
        });
      },
    );

    it('does not allow a failed recovery read or cached catalog to enable rebase', async () => {
      const api = permissionService();
      api.replacePermissions.mockRejectedValue(
        new RoleError('update_uncertain'),
      );
      api.list
        .mockResolvedValueOnce({ roles: [editableRole], nextCursor: null })
        .mockRejectedValue(new RoleError('network_error'));
      const ui = await open(api);
      await ui.select();
      await draft(ui);
      await ui.click(save);
      await ui.click('Consultar roles guardados');
      expect(ui.has(new RoleError('network_error').message)).toBe(true);
      expect(ui.disabled(rebase)).toBe(true);
      expect(ui.disabled(save)).toBe(true);
      expectDraft(ui, savedRole.permissions);
      expect(api.replacePermissions).toHaveBeenCalledTimes(1);
    });

    it('rejects a read begun before the uncertain write as recovery evidence', async () => {
      const api = permissionService();
      const oldRead = deferred<{
        roles: readonly ServerRole[];
        nextCursor: null;
      }>();
      api.list
        .mockResolvedValueOnce({ roles: [editableRole], nextCursor: null })
        .mockReturnValueOnce(oldRead.promise);
      const ui = await open(api);
      await ui.select();
      await draft(ui);
      await ui.click('Consultar roles guardados');
      // A read already pending is not a read requested after this uncertain write.
      api.replacePermissions.mockRejectedValueOnce(
        new RoleError('update_uncertain'),
      );
      // A platform may instead prevent the race by disabling writes during reads.
      if (ui.disabled(save)) {
        expect(api.replacePermissions).not.toHaveBeenCalled();
        await ui.settle(() =>
          oldRead.resolve({ roles: [editableRole], nextCursor: null }),
        );
        expectDraft(ui, savedRole.permissions);
        return;
      }
      await ui.click(save);
      await ui.settle(() =>
        oldRead.resolve({ roles: [savedRole], nextCursor: null }),
      );
      expect(ui.disabled(rebase)).toBe(true);
      expect(ui.disabled(save)).toBe(true);
      expectDraft(ui, savedRole.permissions);
    });

    it('preserves a dirty draft on newer catalog observation and requires another fresh recovery read', async () => {
      const api = permissionService();
      const fresh = { ...savedRole, permissions: ['connect_voice'] as const };
      api.list
        .mockResolvedValueOnce({ roles: [editableRole], nextCursor: null })
        .mockResolvedValue({ roles: [fresh], nextCursor: null });
      const ui = await open(api);
      await ui.select();
      await draft(ui);
      await ui.click('Consultar roles guardados');
      expectDraft(ui, savedRole.permissions);
      expect(ui.disabled(save)).toBe(true);
      expect(ui.disabled(rebase)).toBe(true);
      await ui.click('Consultar roles guardados');
      expect(ui.disabled(rebase)).toBe(false);
      await ui.click(rebase);
      expectDraft(ui, fresh.permissions);
      expect(api.replacePermissions).not.toHaveBeenCalled();
    });

    it('keeps the highest observed version as the recovery floor', async () => {
      const api = permissionService();
      api.list
        .mockResolvedValueOnce({ roles: [editableRole], nextCursor: null })
        .mockResolvedValueOnce({
          roles: [{ ...savedRole, version: 10 }],
          nextCursor: null,
        })
        .mockResolvedValueOnce({ roles: [savedRole], nextCursor: null });
      const ui = await open(api);
      await ui.select();
      await draft(ui);
      await ui.click('Consultar roles guardados');
      await ui.click('Consultar roles guardados');
      expect(ui.disabled(rebase)).toBe(true);
      expect(ui.disabled(save)).toBe(true);
      expectDraft(ui, savedRole.permissions);
    });

    it('preserves a later-page selection until a fresh traversal reaches that UUID, one page per action', async () => {
      const api = permissionService();
      const firstPageRole = { ...otherRole, hierarchyPosition: 0 };
      const cursor = firstPageRole.id;
      api.list
        .mockResolvedValueOnce({ roles: [firstPageRole], nextCursor: cursor })
        .mockResolvedValueOnce({ roles: [editableRole], nextCursor: null })
        .mockResolvedValueOnce({ roles: [firstPageRole], nextCursor: cursor })
        .mockResolvedValueOnce({ roles: [savedRole], nextCursor: null });
      api.replacePermissions.mockRejectedValueOnce(
        new RoleError('version_conflict'),
      );
      const ui = await open(api);
      expect(api.list).toHaveBeenCalledTimes(1);
      await ui.click('Cargar más roles');
      // Later-page roles follow the first page in Servers' hierarchy order.
      await ui.select(1);
      await draft(ui);
      await ui.click(save);
      await ui.click('Consultar roles guardados');
      expect(api.list).toHaveBeenCalledTimes(3);
      expect(api.list).toHaveBeenLastCalledWith(
        serverId,
        null,
        expect.any(AbortSignal),
      );
      expect(ui.editorVisible()).toBe(true);
      expectDraft(ui, savedRole.permissions);
      expect(ui.disabled(rebase)).toBe(true);
      await ui.click('Cerrar roles');
      await ui.click('Roles');
      expect(ui.disabled(save)).toBe(true);
      await ui.click('Cargar más roles');
      expect(api.list).toHaveBeenCalledTimes(4);
      expect(api.list).toHaveBeenLastCalledWith(
        serverId,
        cursor,
        expect.any(AbortSignal),
      );
      expect(ui.disabled(rebase)).toBe(false);
      expectDraft(ui, savedRole.permissions);
      await ui.click(rebase);
      expect(api.replacePermissions).toHaveBeenCalledTimes(1);
    });

    it('makes the editor unavailable only after a completed fresh traversal lacks the selected UUID', async () => {
      const api = permissionService();
      api.list
        .mockResolvedValueOnce({
          roles: [editableRole, otherRole],
          nextCursor: null,
        })
        .mockResolvedValueOnce({ roles: [otherRole], nextCursor: otherRole.id })
        .mockResolvedValueOnce({ roles: [], nextCursor: null });
      const ui = await open(api);
      await ui.select();
      await draft(ui);
      await ui.click('Consultar roles guardados');
      expect(ui.editorVisible()).toBe(true);
      expectDraft(ui, savedRole.permissions);
      await ui.click('Cargar más roles');
      expect(
        ui.has(
          /rol.*(?:no está disponible|no disponible|ya no existe|no se encontr)/i,
        ),
      ).toBe(true);
      expect(ui.editorVisible() ? ui.disabled(save) : true).toBe(true);
      expect(api.replacePermissions).not.toHaveBeenCalled();
    });

    it('distinguishes duplicate names by hierarchy and sends the selected UUID and its own version', async () => {
      const api = permissionService();
      const ui = await open(api);
      const labels = ui.editLabels();
      expect(labels).toHaveLength(2);
      expect(labels[0]).not.toBe(labels[1]);
      expect(labels[0]).toContain(editableRole.name);
      expect(labels[1]).toContain(otherRole.name);
      expect(labels[0]).toMatch(/\b1\b/);
      expect(labels[1]).toMatch(/\b9\b/);
      await ui.select(1);
      expectDraft(ui, otherRole.permissions);
      await ui.click(save);
      await expectSave(api, otherRole, otherRole.permissions);
    });

    it('requires explicit discard before changing a dirty selection', async () => {
      const ui = await open(permissionService());
      await ui.select();
      await draft(ui);
      await ui.select(1);
      expectDraft(ui, savedRole.permissions);
      expect(ui.has(/descartar/i)).toBe(true);
      await ui.click(discard);
      await ui.select(1);
      expectDraft(ui, otherRole.permissions);
    });

    it.each(['unchanged', 'changed', 'older acknowledgement'] as const)(
      'checks the %s draft against the newer catalog baseline before switching roles',
      async (choice) => {
        const api = permissionService();
        const newer = {
          ...savedRole,
          version: 9,
          permissions: ['connect_voice'] as const,
        };
        api.list
          .mockResolvedValueOnce({
            roles: [editableRole, otherRole],
            nextCursor: null,
          })
          .mockResolvedValueOnce({
            roles: [newer, otherRole],
            nextCursor: null,
          });
        const ui = await open(api);
        await ui.select();
        await draft(ui);
        await ui.click(save);
        expect(ui.savedText()).toMatch(/versión\s*:?\s*8/i);
        expectDraft(ui, newer.permissions);
        if (choice === 'changed') await ui.toggle('speak');
        if (choice === 'older acknowledgement') {
          await ui.toggle('connect_voice');
          await ui.toggle('manage_messages');
          await ui.toggle('view_channels');
        }
        const expected =
          choice === 'older acknowledgement'
            ? savedRole.permissions
            : choice === 'changed'
              ? (['connect_voice', 'speak'] as const)
              : newer.permissions;
        await ui.select(1);
        if (choice === 'unchanged') {
          expectDraft(ui, otherRole.permissions);
          expect(ui.has(/Posición jerárquica:\s*9/i)).toBe(true);
          expect(ui.has(/descartá los cambios/i)).toBe(false);
        } else {
          expectDraft(ui, expected);
          expect(ui.has(/descartá los cambios/i)).toBe(true);
          await ui.click(discard);
          await ui.select(1);
          expectDraft(ui, otherRole.permissions);
          expect(ui.has(/Posición jerárquica:\s*9/i)).toBe(true);
        }
        expect(api.list).toHaveBeenCalledTimes(2);
        expect(api.replacePermissions).toHaveBeenCalledTimes(1);
      },
    );

    it('does not bypass unresolved recovery by discarding, switching roles and returning', async () => {
      const api = permissionService();
      api.replacePermissions.mockRejectedValueOnce(
        new RoleError('update_uncertain'),
      );
      const ui = await open(api);
      await ui.select();
      await draft(ui);
      await ui.click(save);
      await ui.select(1);
      // Either stay on the guarded editor or accept explicit discard and switch.
      if (ui.has(/descartar/i)) await ui.click(discard);
      await ui.select(0);
      expect(ui.disabled(save)).toBe(true);
      expect(ui.disabled(rebase)).toBe(true);
      expect(api.replacePermissions).toHaveBeenCalledTimes(1);
    });

    it('preserves the draft on ordinary close/reopen without issuing a new read or write', async () => {
      const api = permissionService();
      const ui = await open(api);
      await ui.select();
      await draft(ui);
      await ui.dismiss();
      expect(ui.editorVisible()).toBe(false);
      await ui.click('Roles');
      expectDraft(ui, savedRole.permissions);
      await ui.select(1);
      expectDraft(ui, savedRole.permissions);
      expect(ui.has(/descartá los cambios/i)).toBe(true);
      expect(api.list).toHaveBeenCalledTimes(1);
      expect(api.replacePermissions).not.toHaveBeenCalled();
    });

    it('preserves dirty state and pending PUT through renewal of the same logical login', async () => {
      const api = permissionService();
      const pending = deferred<ServerRole>();
      api.replacePermissions.mockReturnValueOnce(pending.promise);
      const ui = await open(api);
      await ui.select();
      await draft(ui);
      await ui.settle(() =>
        setActiveSession({
          ...session,
          accessToken: 'renewed-role-test-access',
        }),
      );
      expectDraft(ui, savedRole.permissions);
      expect(api.list).toHaveBeenCalledTimes(1);
      await ui.click(save);
      const signal = api.replacePermissions.mock.calls[0][3];
      await ui.settle(() =>
        setActiveSession({
          ...session,
          accessToken: 'renewed-again-role-test-access',
        }),
      );
      expect(signal.aborted).toBe(false);
      await ui.settle(() => pending.resolve(savedRole));
      expect(ui.savedText()).toMatch(/versión\s*:?\s*8/i);
    });

    it.each(['server', 'adapter', 'login'] as const)(
      'retires selection, feedback and late writes on %s replacement',
      async (scope) => {
        const api = permissionService();
        const pending = deferred<ServerRole>();
        api.replacePermissions.mockReturnValueOnce(pending.promise);
        const ui = await open(api);
        await ui.select();
        await draft(ui);
        await ui.click(save);
        const signal = api.replacePermissions.mock.calls[0][3];
        const replacement = permissionService([otherRole]);
        if (scope === 'login') {
          await ui.settle(() =>
            setActiveSession({
              ...session,
              identity: {
                ...session.identity,
                sessionId: '66666666-6666-4666-8666-666666666666',
              },
            }),
          );
        } else {
          await ui.replace(
            scope === 'server' ? otherServerId : serverId,
            scope === 'adapter' ? replacement : api,
          );
        }
        expect(signal.aborted).toBe(true);
        expect(ui.editorVisible()).toBe(false);
        await ui.settle(() => pending.resolve(savedRole));
        expect(ui.editorVisible()).toBe(false);
        expect(ui.savedVisible()).toBe(false);
        expect(api.list).toHaveBeenCalledTimes(scope === 'adapter' ? 1 : 2);
        expect(replacement.replacePermissions).not.toHaveBeenCalled();
      },
    );

    it.each(['server', 'adapter', 'login'] as const)(
      'ignores a late recovery read after %s replacement',
      async (scope) => {
        const api = permissionService();
        const late = deferred<{
          roles: readonly ServerRole[];
          nextCursor: null;
        }>();
        api.list
          .mockResolvedValueOnce({ roles: [editableRole], nextCursor: null })
          .mockReturnValueOnce(late.promise)
          .mockResolvedValue({ roles: [otherRole], nextCursor: null });
        api.replacePermissions.mockRejectedValueOnce(
          new RoleError('update_uncertain'),
        );
        const ui = await open(api);
        await ui.select();
        await ui.click(save);
        await ui.click('Consultar roles guardados');
        const signal = api.list.mock.calls[1][2];
        const replacement = permissionService([otherRole]);
        if (scope === 'login') {
          await ui.settle(() =>
            setActiveSession({
              ...session,
              identity: {
                ...session.identity,
                userId: '77777777-7777-4777-8777-777777777777',
              },
            }),
          );
        } else {
          await ui.replace(
            scope === 'server' ? otherServerId : serverId,
            scope === 'adapter' ? replacement : api,
          );
        }
        expect(signal.aborted).toBe(true);
        await ui.settle(() =>
          late.resolve({ roles: [savedRole], nextCursor: null }),
        );
        expect(ui.editorVisible()).toBe(false);
        expect(ui.has(new RoleError('update_uncertain').message)).toBe(false);
        expect(api.replacePermissions).toHaveBeenCalledTimes(1);
        expect(api.list).toHaveBeenCalledTimes(scope === 'adapter' ? 2 : 3);
      },
    );

    it('preserves the uncertainty guard through same-login token renewal', async () => {
      const api = permissionService();
      api.replacePermissions.mockRejectedValueOnce(
        new RoleError('update_uncertain'),
      );
      const ui = await open(api);
      await ui.select();
      await draft(ui);
      await ui.click(save);
      await ui.settle(() =>
        setActiveSession({
          ...session,
          accessToken: 'renewed-role-test-access',
        }),
      );
      expect(ui.has(new RoleError('update_uncertain').message)).toBe(true);
      expectDraft(ui, savedRole.permissions);
      expect(ui.disabled(save)).toBe(true);
      expect(ui.disabled(rebase)).toBe(true);
      expect(api.list).toHaveBeenCalledTimes(1);
      expect(api.replacePermissions).toHaveBeenCalledTimes(1);
    });

    it.each(['session_expired', 'forbidden', 'unavailable'] as const)(
      'hides protected catalog and editor after terminal read loss (%s)',
      async (code) => {
        const api = permissionService();
        api.list
          .mockResolvedValueOnce({ roles: [editableRole], nextCursor: null })
          .mockRejectedValue(new RoleError(code));
        const ui = await open(api);
        await ui.select();
        await draft(ui);
        await ui.click('Consultar roles guardados');
        expect(ui.has(new RoleError(code).message)).toBe(true);
        expect(ui.editorVisible()).toBe(false);
        expect(ui.has(editableRole.name)).toBe(false);
        expect(ui.checkboxCount()).toBe(0);
        expect(api.replacePermissions).not.toHaveBeenCalled();
      },
    );

    it.each(['session_expired', 'unavailable'] as const)(
      'hides protected catalog and editor after terminal write loss (%s)',
      async (code) => {
        const api = permissionService();
        api.replacePermissions.mockRejectedValueOnce(new RoleError(code));
        const ui = await open(api);
        await ui.select();
        await draft(ui);
        await ui.click(save);
        expect(ui.has(new RoleError(code).message)).toBe(true);
        expect(ui.editorVisible()).toBe(false);
        expect(ui.has(editableRole.name)).toBe(false);
        expect(ui.checkboxCount()).toBe(0);
        expect(api.replacePermissions).toHaveBeenCalledTimes(1);
      },
    );
  });
}
