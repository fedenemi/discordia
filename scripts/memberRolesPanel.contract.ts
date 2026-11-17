import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  RoleError,
  setActiveSession,
  clearActiveSession,
  type MemberRolePage,
  type MemberRoleChangeResult,
  type ServerMemberPage,
  type RolePage,
} from '@discordia/shared';
import {
  panelFixture,
  firstMember,
  secondMember,
  roster,
  assignmentPage,
  change,
  presentation,
  deferred,
  role,
  secondRole,
  serverId,
  otherServerId,
  session,
  type PanelFixture,
} from './memberRolesPanel.fixtures';

/** Test-only observation seam for two current renderers. It dispatches native
 * or DOM interactions but never implements role/name state or permission rules.
 */
export type MemberRolesPanelView = {
  text(): string;
  group(label: string): string;
  statuses(): string;
  errors(): string;
  chooseMember(id: string): Promise<void>;
  chooseRole(position: number): Promise<void>;
  press(label: string): Promise<void>;
  /** Read one collection again: its retry button when the panel offers one,
   * otherwise the live event that makes a healthy collection read again. */
  reread(collection: 'members' | 'roles' | 'assignments'): Promise<void>;
  pressTwice(label: string): Promise<void>;
  disabled(label: string): boolean;
  memberDisabled(id: string): boolean;
  roleDisabled(position: number): boolean;
  back(): Promise<void>;
  update(fixture: PanelFixture, scopeId: string): Promise<void>;
  unmount(): Promise<void>;
};
export type CreateMemberRolesPanelView = (
  fixture: PanelFixture,
  scopeId?: string,
) => Promise<MemberRolesPanelView>;
const assign = 'Asignar rol';
const remove = 'Quitar rol';
const close = 'Cerrar roles de miembros';
const retryName = `Reintentar nombre de ${firstMember.membershipId}`;
const label = (position: number) =>
  new RegExp(`${role.name}.*posición ${position}`, 'i');

/** Register the same observable role-management requirements on both UIs.
 * Assertions inspect existing adapter calls and accessible presentation. These
 * cases run against each platform's production panel implementation.
 */
export function memberRolesPanelContract(
  platform: string,
  show: CreateMemberRolesPanelView,
) {
  describe(`${platform} DIS-184 panel contract`, () => {
    it('displays equal names with secondary identities and selects a membership, never a display name/user ID', async () => {
      const fixture = panelFixture();
      const view = await show(fixture);
      expect(view.group('Miembros')).toContain('Alex');
      expect(view.group('Miembros')).toContain(firstMember.membershipId);
      expect(view.group('Miembros')).toContain(secondMember.membershipId);
      expect(fixture.adapter.readMemberRoles).not.toHaveBeenCalled();
      await view.chooseMember(secondMember.membershipId);
      expect(fixture.adapter.readMemberRoles).toHaveBeenCalledExactlyOnceWith(
        serverId,
        secondMember.membershipId,
        null,
        expect.any(AbortSignal),
      );
      expect(fixture.adapter.assignRole).not.toHaveBeenCalled();
      expect(fixture.adapter.removeRole).not.toHaveBeenCalled();
    });

    it('distinguishes equal role labels by position and shows multiple assignments', async () => {
      const fixture = panelFixture();
      vi.mocked(fixture.adapter.readMemberRoles).mockResolvedValue({
        ...assignmentPage,
        assignedRoleIds: [role.id, secondRole.id],
      });
      const view = await show(fixture);
      await view.chooseMember(firstMember.membershipId);
      expect(view.group('Roles asignados')).toMatch(label(1));
      expect(view.group('Roles asignados')).toMatch(label(2));
      await view.chooseRole(2);
      expect(view.disabled(assign)).toBe(true);
      expect(view.disabled(remove)).toBe(false);
    });

    it('offers no mutation without a selected member and role', async () => {
      const fixture = panelFixture();
      const view = await show(fixture);
      expect(view.disabled(assign)).toBe(true);
      expect(view.disabled(remove)).toBe(true);
      await view.chooseMember(firstMember.membershipId);
      expect(view.disabled(assign)).toBe(true);
      expect(view.disabled(remove)).toBe(true);
      expect(fixture.adapter.assignRole).not.toHaveBeenCalled();
    });

    it('shows a complete zero-role assignment set and permits an explicit grant', async () => {
      const fixture = panelFixture();
      vi.mocked(fixture.adapter.readMemberRoles).mockResolvedValue({
        ...assignmentPage,
        assignedRoleIds: [],
      });
      const view = await show(fixture);
      await view.chooseMember(firstMember.membershipId);
      expect(view.group('Roles asignados')).toMatch(/sin roles asignados/i);
      await view.chooseRole(1);
      expect(view.disabled(assign)).toBe(false);
      expect(view.disabled(remove)).toBe(true);
      await view.press(assign);
      expect(fixture.adapter.assignRole).toHaveBeenCalledExactlyOnceWith(
        serverId,
        firstMember.membershipId,
        role.id,
        expect.any(AbortSignal),
      );
    });

    it('shows an empty catalog without inventing a candidate or removing assignments', async () => {
      const fixture = panelFixture();
      vi.mocked(fixture.adapter.list).mockResolvedValue({
        roles: [],
        nextCursor: null,
      });
      const view = await show(fixture);
      await view.chooseMember(firstMember.membershipId);
      expect(view.group('Catálogo de roles')).toMatch(/no hay roles/i);
      expect(view.group('Roles asignados')).toContain(role.id);
      expect(view.group('Roles asignados')).toMatch(/sin resolver/i);
      expect(view.disabled(assign)).toBe(true);
      expect(view.disabled(remove)).toBe(true);
      expect(fixture.adapter.removeRole).not.toHaveBeenCalled();
    });

    it('pages members, roles and assignments independently without draining their cursors', async () => {
      const fixture = panelFixture();
      const membersCursor = 'members-next';
      const rolesCursor = role.id;
      const assignmentsCursor = 'assignments-next';
      vi.mocked(fixture.adapter.listMembers)
        .mockResolvedValueOnce({
          ...roster,
          members: [firstMember],
          nextCursor: membersCursor,
        })
        .mockResolvedValue({ ...roster, members: [secondMember] });
      vi.mocked(fixture.adapter.list)
        .mockResolvedValueOnce({ roles: [role], nextCursor: rolesCursor })
        .mockResolvedValue({ roles: [secondRole], nextCursor: null });
      vi.mocked(fixture.adapter.readMemberRoles)
        .mockResolvedValueOnce({
          ...assignmentPage,
          assignedRoleIds: [],
          nextCursor: assignmentsCursor,
        })
        .mockResolvedValue({
          ...assignmentPage,
          assignedRoleIds: [secondRole.id],
        });
      const view = await show(fixture);
      await view.chooseMember(firstMember.membershipId);
      await view.chooseRole(1);
      expect(view.group('Miembros')).toMatch(/parcial/i);
      expect(view.group('Catálogo de roles')).toMatch(/parcial/i);
      expect(view.group('Roles asignados')).toMatch(/parcial/i);
      expect(view.group('Roles asignados')).not.toMatch(/sin roles asignados/i);
      expect(view.disabled(assign)).toBe(true);
      expect(view.disabled(remove)).toBe(true);
      expect(fixture.adapter.listMembers).toHaveBeenCalledTimes(1);
      expect(fixture.adapter.list).toHaveBeenCalledTimes(1);
      expect(fixture.adapter.readMemberRoles).toHaveBeenCalledTimes(1);
      await view.press('Cargar más miembros');
      expect(fixture.adapter.listMembers).toHaveBeenNthCalledWith(
        2,
        serverId,
        membersCursor,
        expect.any(AbortSignal),
      );
      expect(fixture.adapter.list).toHaveBeenCalledTimes(1);
      expect(fixture.adapter.readMemberRoles).toHaveBeenCalledTimes(1);
      await view.press('Cargar más roles');
      expect(fixture.adapter.list).toHaveBeenNthCalledWith(
        2,
        serverId,
        rolesCursor,
        expect.any(AbortSignal),
      );
      expect(fixture.adapter.readMemberRoles).toHaveBeenCalledTimes(1);
      await view.press('Cargar más asignaciones');
      expect(fixture.adapter.readMemberRoles).toHaveBeenNthCalledWith(
        2,
        serverId,
        firstMember.membershipId,
        assignmentsCursor,
        expect.any(AbortSignal),
      );
      expect(view.group('Roles asignados')).toMatch(label(2));
      expect(view.disabled(assign)).toBe(false);
      expect(fixture.profileNamesReader).toHaveBeenNthCalledWith(
        2,
        [secondMember.userId],
        expect.any(AbortSignal),
      );
    });

    it('refreshes each collection without sending unrelated reads or mutations', async () => {
      const fixture = panelFixture();
      const view = await show(fixture);
      await view.chooseMember(firstMember.membershipId);
      await view.reread('members');
      expect(fixture.adapter.listMembers).toHaveBeenNthCalledWith(
        2,
        serverId,
        null,
        expect.any(AbortSignal),
      );
      expect(fixture.adapter.list).toHaveBeenCalledTimes(1);
      expect(fixture.adapter.readMemberRoles).toHaveBeenCalledTimes(1);
      await view.reread('roles');
      expect(fixture.adapter.list).toHaveBeenNthCalledWith(
        2,
        serverId,
        null,
        expect.any(AbortSignal),
      );
      expect(fixture.adapter.readMemberRoles).toHaveBeenCalledTimes(1);
      await view.reread('assignments');
      expect(fixture.adapter.readMemberRoles).toHaveBeenNthCalledWith(
        2,
        serverId,
        firstMember.membershipId,
        null,
        expect.any(AbortSignal),
      );
      expect(fixture.adapter.assignRole).not.toHaveBeenCalled();
      expect(fixture.adapter.removeRole).not.toHaveBeenCalled();
    });

    it.each(['members', 'roles', 'assignments'] as const)(
      'blocks duplicate %s continuation presses while one page is pending',
      async (collection) => {
        const fixture = panelFixture();
        const members = deferred<ServerMemberPage>();
        const roles = deferred<RolePage>();
        const assignments = deferred<MemberRolePage>();
        if (collection === 'members')
          vi.mocked(fixture.adapter.listMembers)
            .mockResolvedValueOnce({ ...roster, nextCursor: 'next-members' })
            .mockReturnValueOnce(members.promise);
        if (collection === 'roles')
          vi.mocked(fixture.adapter.list)
            .mockResolvedValueOnce({ roles: [role], nextCursor: role.id })
            .mockReturnValueOnce(roles.promise);
        if (collection === 'assignments')
          vi.mocked(fixture.adapter.readMemberRoles)
            .mockResolvedValueOnce({
              ...assignmentPage,
              nextCursor: 'next-assignments',
            })
            .mockReturnValueOnce(assignments.promise);
        const view = await show(fixture);
        await view.chooseMember(firstMember.membershipId);
        const control = {
          members: 'Cargar más miembros',
          roles: 'Cargar más roles',
          assignments: 'Cargar más asignaciones',
        }[collection];
        await view.pressTwice(control);
        expect(view.disabled(control)).toBe(true);
        const reader = {
          members: fixture.adapter.listMembers,
          roles: fixture.adapter.list,
          assignments: fixture.adapter.readMemberRoles,
        }[collection];
        expect(reader).toHaveBeenCalledTimes(2);
        await act(async () => {
          if (collection === 'members') members.resolve(roster);
          if (collection === 'roles')
            roles.resolve({ roles: [secondRole], nextCursor: null });
          if (collection === 'assignments')
            assignments.resolve({
              ...assignmentPage,
              assignedRoleIds: [secondRole.id],
            });
        });
        expect(reader).toHaveBeenCalledTimes(2);
      },
    );

    it('retains an unresolved assignment ID until further catalog pages provide its label', async () => {
      const fixture = panelFixture();
      vi.mocked(fixture.adapter.list)
        .mockResolvedValueOnce({ roles: [role], nextCursor: role.id })
        .mockResolvedValue({ roles: [secondRole], nextCursor: null });
      vi.mocked(fixture.adapter.readMemberRoles).mockResolvedValue({
        ...assignmentPage,
        assignedRoleIds: [secondRole.id],
      });
      const view = await show(fixture);
      await view.chooseMember(firstMember.membershipId);
      expect(view.group('Roles asignados')).toContain(secondRole.id);
      expect(view.group('Roles asignados')).toMatch(/sin resolver/i);
      await view.press('Cargar más roles');
      expect(view.group('Roles asignados')).toMatch(label(2));
      expect(view.group('Roles asignados')).not.toMatch(/sin resolver/i);
      expect(fixture.adapter.readMemberRoles).toHaveBeenCalledTimes(1);
    });

    it.each(['omitted', 'failed'] as const)(
      'blocks role changes for an %s name and exposes safe explicit retry',
      async (outcome) => {
        const fixture = panelFixture();
        if (outcome === 'omitted')
          fixture.profileNamesReader.mockResolvedValueOnce(new Map());
        else
          fixture.profileNamesReader.mockRejectedValueOnce(
            new Error('private-profile-provider-detail'),
          );
        const view = await show(fixture);
        expect(view.errors()).toMatch(/nombre.*(disponible|resolver)/i);
        expect(view.text()).not.toContain('private-profile-provider-detail');
        await view.chooseMember(firstMember.membershipId);
        await view.chooseRole(2);
        expect(view.disabled(assign)).toBe(true);
        expect(view.disabled(remove)).toBe(true);
        expect(fixture.profileNamesReader).toHaveBeenCalledTimes(1);
        await view.press(retryName);
        expect(fixture.profileNamesReader).toHaveBeenNthCalledWith(
          2,
          [firstMember.userId],
          expect.any(AbortSignal),
        );
        expect(view.disabled(assign)).toBe(false);
        expect(fixture.adapter.assignRole).not.toHaveBeenCalled();
      },
    );

    it('blocks changes while a selected name is still loading', async () => {
      const fixture = panelFixture();
      const names = deferred<ReadonlyMap<string, string>>();
      fixture.profileNamesReader.mockReturnValueOnce(names.promise);
      const view = await show(fixture);
      await view.chooseMember(firstMember.membershipId);
      await view.chooseRole(2);
      expect(view.statuses()).toMatch(/cargando.*nombres/i);
      expect(view.disabled(assign)).toBe(true);
      await act(async () =>
        names.resolve(
          new Map([
            [firstMember.userId, 'Alex'],
            [secondMember.userId, 'Alex'],
          ]),
        ),
      );
      expect(view.disabled(assign)).toBe(false);
    });

    it('keeps overlapping Servers grants after removing one of multiple assignments', async () => {
      const fixture = panelFixture();
      vi.mocked(fixture.adapter.readMemberRoles)
        .mockResolvedValueOnce({
          ...assignmentPage,
          assignedRoleIds: [role.id, secondRole.id],
        })
        .mockResolvedValue({
          ...assignmentPage,
          accessVersion: '2',
          assignedRoleIds: [secondRole.id],
        });
      const view = await show(fixture);
      await view.chooseMember(firstMember.membershipId);
      await view.chooseRole(1);
      await view.press(remove);
      expect(fixture.adapter.removeRole).toHaveBeenCalledExactlyOnceWith(
        serverId,
        firstMember.membershipId,
        role.id,
        expect.any(AbortSignal),
      );
      expect(view.statuses()).toMatch(
        /(retiro|eliminación|remoción|cambio)\s+confirmad/i,
      );
      expect(view.group('Roles asignados')).toMatch(label(2));
      expect(view.group('Roles asignados')).not.toMatch(label(1));
      expect(view.group('Permisos del servidor')).toMatch(
        /Enviar mensajes\s*:?\s*permitido/i,
      );
      expect(fixture.adapter.assignRole).not.toHaveBeenCalled();
    });

    it('uses Servers permission truth including bypass, restrictions and evaluation time, despite contradictory catalog grants', async () => {
      const fixture = panelFixture();
      const authority = {
        ...presentation,
        explicitGrants: ['send_messages', 'speak'] as const,
        isOwner: true,
        isAdministrator: true,
        eligibility: {
          ...presentation.eligibility,
          send_messages: false,
          speak: false,
          manage_roles: true,
        },
        restrictedPermissions: ['send_messages', 'speak'] as const,
        muteExpiresAt: '2026-10-10T15:00:00Z',
        evaluatedAt: '2026-10-10T14:00:00.123456Z',
      };
      vi.mocked(fixture.adapter.list).mockResolvedValue({
        roles: [{ ...role, permissions: ['administrator'] }],
        nextCursor: null,
      });
      vi.mocked(fixture.adapter.readMemberRoles).mockResolvedValue({
        ...assignmentPage,
        permissionPresentation: authority,
      });
      const view = await show(fixture);
      await view.chooseMember(firstMember.membershipId);
      const summary = view.group('Permisos del servidor');
      expect(summary).toMatch(/Propietario\s*:?\s*sí/i);
      expect(summary).toMatch(/Administrador\s*:?\s*sí/i);
      expect(summary).toMatch(
        /Enviar mensajes\s*:?\s*(restringido|no permitido)/i,
      );
      expect(summary).toMatch(/Hablar\s*:?\s*(restringido|no permitido)/i);
      expect(summary).toMatch(/Gestionar roles\s*:?\s*permitido/i);
      expect(summary).toContain(authority.muteExpiresAt);
      expect(summary).toContain(authority.evaluatedAt);
      expect(summary).toMatch(
        /concesiones explícitas.*Enviar mensajes.*Hablar/is,
      );
      expect(summary).toMatch(/nivel.*servidor/i);
    });

    it.each([
      { isOwner: true, isAdministrator: false },
      { isOwner: false, isAdministrator: true },
      { isOwner: false, isAdministrator: false },
    ])(
      'presents independent owner/administrator flags $isOwner/$isAdministrator',
      async (flags) => {
        const fixture = panelFixture();
        vi.mocked(fixture.adapter.readMemberRoles).mockResolvedValue({
          ...assignmentPage,
          permissionPresentation: { ...presentation, ...flags },
        });
        const view = await show(fixture);
        await view.chooseMember(firstMember.membershipId);
        expect(view.group('Permisos del servidor')).toMatch(
          new RegExp(
            `Propietario\\s*:?\\s*${flags.isOwner ? 'sí' : 'no'}`,
            'i',
          ),
        );
        expect(view.group('Permisos del servidor')).toMatch(
          new RegExp(
            `Administrador\\s*:?\\s*${flags.isAdministrator ? 'sí' : 'no'}`,
            'i',
          ),
        );
      },
    );

    it('renders a later time-dependent permission evaluation at the same access version', async () => {
      const fixture = panelFixture();
      const muted = {
        ...presentation,
        eligibility: { ...presentation.eligibility, speak: false },
        restrictedPermissions: ['speak'] as const,
        muteExpiresAt: '2026-10-10T14:30:00Z',
        evaluatedAt: '2026-10-10T14:00:00Z',
      };
      const later = { ...presentation, evaluatedAt: '2026-10-10T15:00:00Z' };
      vi.mocked(fixture.adapter.readMemberRoles)
        .mockResolvedValueOnce({
          ...assignmentPage,
          permissionPresentation: muted,
        })
        .mockResolvedValue({
          ...assignmentPage,
          permissionPresentation: later,
        });
      const view = await show(fixture);
      await view.chooseMember(firstMember.membershipId);
      expect(view.group('Permisos del servidor')).toMatch(
        /Hablar\s*:?\s*(restringido|no permitido)/i,
      );
      await view.reread('assignments');
      expect(view.group('Permisos del servidor')).toMatch(
        /Hablar\s*:?\s*permitido/i,
      );
      expect(view.group('Permisos del servidor')).toContain(later.evaluatedAt);
      expect(view.group('Permisos del servidor')).not.toContain(
        muted.evaluatedAt,
      );
      expect(fixture.adapter.list).toHaveBeenCalledTimes(1);
    });

    it('serializes same-turn duplicate presses and locks member/role selection and close/back while pending', async () => {
      const fixture = panelFixture();
      const command = deferred<MemberRoleChangeResult>();
      vi.mocked(fixture.adapter.assignRole).mockReturnValueOnce(
        command.promise,
      );
      vi.mocked(fixture.adapter.readMemberRoles)
        .mockResolvedValueOnce(assignmentPage)
        .mockResolvedValue({
          ...assignmentPage,
          accessVersion: '2',
          assignedRoleIds: [role.id, secondRole.id],
        });
      const view = await show(fixture);
      await view.chooseMember(firstMember.membershipId);
      await view.chooseRole(2);
      await view.pressTwice(assign);
      expect(fixture.adapter.assignRole).toHaveBeenCalledTimes(1);
      expect(view.disabled(assign)).toBe(true);
      expect(view.disabled(remove)).toBe(true);
      expect(view.disabled(close)).toBe(true);
      expect(view.memberDisabled(secondMember.membershipId)).toBe(true);
      expect(view.roleDisabled(1)).toBe(true);
      await view.chooseMember(secondMember.membershipId);
      await view.press(close);
      await view.back();
      expect(fixture.onClose).not.toHaveBeenCalled();
      expect(fixture.adapter.readMemberRoles).toHaveBeenCalledTimes(1);
      await act(async () =>
        command.resolve({ ...change, roleId: secondRole.id }),
      );
      expect(view.statuses()).toMatch(/(asignación|cambio)\s+confirmad/i);
      expect(view.disabled(close)).toBe(false);
      expect(fixture.adapter.assignRole).toHaveBeenCalledExactlyOnceWith(
        serverId,
        firstMember.membershipId,
        secondRole.id,
        expect.any(AbortSignal),
      );
    });

    it('retains acknowledgement after failed refresh and recovers by reading without replay', async () => {
      const fixture = panelFixture();
      vi.mocked(fixture.adapter.readMemberRoles)
        .mockResolvedValueOnce(assignmentPage)
        .mockRejectedValueOnce(new RoleError('network_error'))
        .mockResolvedValueOnce({
          ...assignmentPage,
          accessVersion: '2',
          assignedRoleIds: [role.id, secondRole.id],
        })
        .mockResolvedValue({
          ...assignmentPage,
          accessVersion: '3',
          assignedRoleIds: [role.id],
        });
      vi.mocked(fixture.adapter.removeRole).mockResolvedValue({
        ...change,
        roleId: secondRole.id,
        assigned: false,
        accessVersion: '3',
      });
      const view = await show(fixture);
      await view.chooseMember(firstMember.membershipId);
      await view.chooseRole(2);
      await view.press(assign);
      expect(view.statuses()).toMatch(/(asignación|cambio)\s+confirmad/i);
      expect(view.errors()).toContain(new RoleError('network_error').message);
      expect(view.group('Roles asignados')).toMatch(/desactualizad/i);
      expect(view.disabled(assign)).toBe(true);
      expect(view.disabled(remove)).toBe(true);
      await view.reread('assignments');
      expect(view.group('Roles asignados')).toMatch(label(2));
      expect(view.errors()).not.toContain(
        new RoleError('network_error').message,
      );
      expect(fixture.adapter.assignRole).toHaveBeenCalledTimes(1);
      expect(view.disabled(remove)).toBe(false);
      await view.press(remove);
      expect(fixture.adapter.removeRole).toHaveBeenCalledExactlyOnceWith(
        serverId,
        firstMember.membershipId,
        secondRole.id,
        expect.any(AbortSignal),
      );
      expect(view.statuses()).toMatch(
        /(retiro|eliminación|remoción|cambio)\s+confirmad/i,
      );
      expect(view.group('Roles asignados')).not.toMatch(label(2));
      expect(fixture.adapter.assignRole).toHaveBeenCalledTimes(1);
      expect(fixture.adapter.readMemberRoles).toHaveBeenCalledTimes(4);
    });

    it('recovers uncertainty with reads and permits a new intentional command without replay', async () => {
      const fixture = panelFixture();
      vi.mocked(fixture.adapter.assignRole).mockRejectedValueOnce(
        new RoleError('assignment_uncertain'),
      );
      vi.mocked(fixture.adapter.readMemberRoles)
        .mockResolvedValueOnce(assignmentPage)
        .mockRejectedValueOnce(new RoleError('network_error'))
        .mockResolvedValueOnce({
          ...assignmentPage,
          accessVersion: '2',
          assignedRoleIds: [role.id, secondRole.id],
        })
        .mockResolvedValue({
          ...assignmentPage,
          accessVersion: '3',
          assignedRoleIds: [role.id],
        });
      vi.mocked(fixture.adapter.removeRole).mockResolvedValue({
        ...change,
        roleId: secondRole.id,
        assigned: false,
        accessVersion: '3',
      });
      const view = await show(fixture);
      await view.chooseMember(firstMember.membershipId);
      await view.chooseRole(2);
      await view.press(assign);
      expect(view.errors()).toContain(
        new RoleError('assignment_uncertain').message,
      );
      expect(view.errors()).toContain(new RoleError('network_error').message);
      expect(view.statuses()).not.toMatch(/(asignación|cambio)\s+confirmad/i);
      expect(view.disabled(assign)).toBe(true);
      await view.reread('assignments');
      expect(view.group('Roles asignados')).toMatch(label(2));
      expect(view.statuses()).not.toMatch(/(asignación|cambio)\s+confirmad/i);
      expect(fixture.adapter.assignRole).toHaveBeenCalledTimes(1);
      expect(fixture.adapter.readMemberRoles).toHaveBeenCalledTimes(3);
      expect(fixture.adapter.removeRole).not.toHaveBeenCalled();
      expect(view.disabled(remove)).toBe(false);
      await view.press(remove);
      expect(fixture.adapter.removeRole).toHaveBeenCalledExactlyOnceWith(
        serverId,
        firstMember.membershipId,
        secondRole.id,
        expect.any(AbortSignal),
      );
      expect(view.statuses()).toMatch(
        /(retiro|eliminación|remoción|cambio)\s+confirmad/i,
      );
      expect(view.group('Roles asignados')).toMatch(label(1));
      expect(view.group('Roles asignados')).not.toMatch(label(2));
      expect(fixture.adapter.assignRole).toHaveBeenCalledTimes(1);
      expect(fixture.adapter.readMemberRoles).toHaveBeenCalledTimes(4);
    });

    it.each(['forbidden', 'unavailable', 'session_expired'] as const)(
      'shows safe %s read denial and hides protected assignments',
      async (code) => {
        const fixture = panelFixture();
        vi.mocked(fixture.adapter.readMemberRoles)
          .mockResolvedValueOnce(assignmentPage)
          .mockRejectedValueOnce(new RoleError(code));
        const view = await show(fixture);
        await view.chooseMember(firstMember.membershipId);
        await view.chooseRole(1);
        await view.reread('assignments');
        expect(view.errors()).toContain(new RoleError(code).message);
        expect(view.text()).not.toContain(presentation.evaluatedAt);
        expect(view.disabled(assign)).toBe(true);
        expect(view.disabled(remove)).toBe(true);
        expect(fixture.adapter.removeRole).not.toHaveBeenCalled();
      },
    );

    it('shows definitive mutation denial without success, optimism or automatic retry', async () => {
      const fixture = panelFixture();
      vi.mocked(fixture.adapter.assignRole).mockRejectedValueOnce(
        new RoleError('forbidden'),
      );
      const view = await show(fixture);
      await view.chooseMember(firstMember.membershipId);
      await view.chooseRole(2);
      await view.press(assign);
      expect(view.errors()).toContain(new RoleError('forbidden').message);
      expect(view.statuses()).not.toMatch(/(asignación|cambio)\s+confirmad/i);
      expect(view.disabled(assign)).toBe(true);
      expect(fixture.adapter.assignRole).toHaveBeenCalledTimes(1);
      expect(fixture.adapter.readMemberRoles).toHaveBeenCalledTimes(1);
    });

    it('marks a failed roster refresh stale without letting missing first-page rows prove absence', async () => {
      const fixture = panelFixture();
      vi.mocked(fixture.adapter.listMembers)
        .mockResolvedValueOnce(roster)
        .mockRejectedValueOnce(new RoleError('network_error'))
        .mockResolvedValue({
          ...roster,
          members: [secondMember],
          nextCursor: 'another-page',
        });
      const view = await show(fixture);
      await view.chooseMember(firstMember.membershipId);
      await view.reread('members');
      expect(view.group('Miembros')).toMatch(/desactualizad/i);
      await view.reread('members');
      expect(view.group('Miembros')).toMatch(/parcial/i);
      expect(view.text()).not.toMatch(
        /miembro.*(eliminado|abandonó|no pertenece)/i,
      );
      expect(fixture.adapter.assignRole).not.toHaveBeenCalled();
    });

    it('retires a replaced selected incarnation on a partial refresh and targets only an explicitly selected replacement', async () => {
      const fixture = panelFixture();
      const rejoined = {
        ...firstMember,
        membershipId: '00000000-0000-4000-8000-000000000909',
      };
      vi.mocked(fixture.adapter.listMembers)
        .mockResolvedValueOnce(roster)
        .mockResolvedValueOnce({
          ...roster,
          accessVersion: '2',
          members: [rejoined],
          nextCursor: 'remaining-members',
        });
      const replacementPage = {
        ...assignmentPage,
        membershipId: rejoined.membershipId,
        accessVersion: '2',
      };
      vi.mocked(fixture.adapter.readMemberRoles)
        .mockResolvedValueOnce(assignmentPage)
        .mockResolvedValueOnce(replacementPage)
        .mockResolvedValueOnce({
          ...replacementPage,
          assignedRoleIds: [role.id, secondRole.id],
        });
      const view = await show(fixture);
      await view.chooseMember(firstMember.membershipId);
      await view.chooseRole(2);
      expect(view.disabled(assign)).toBe(false);
      await view.reread('members');
      expect(view.group('Miembros')).not.toContain(firstMember.membershipId);
      expect(view.group('Miembros')).toContain(rejoined.membershipId);
      expect(view.group('Miembros')).toContain(secondMember.membershipId);
      expect(view.group('Roles asignados')).toMatch(/seleccioná un miembro/i);
      expect(view.group('Permisos del servidor')).not.toContain(
        presentation.evaluatedAt,
      );
      expect(view.disabled(assign)).toBe(true);
      expect(view.disabled(remove)).toBe(true);
      expect(fixture.adapter.readMemberRoles).toHaveBeenCalledTimes(1);
      expect(fixture.profileNamesReader).toHaveBeenNthCalledWith(
        2,
        [firstMember.userId],
        expect.any(AbortSignal),
      );
      await view.chooseMember(rejoined.membershipId);
      expect(fixture.adapter.readMemberRoles).toHaveBeenNthCalledWith(
        2,
        serverId,
        rejoined.membershipId,
        null,
        expect.any(AbortSignal),
      );
      expect(view.disabled(assign)).toBe(true);
      await view.chooseRole(2);
      await view.press(assign);
      expect(fixture.adapter.assignRole).toHaveBeenCalledExactlyOnceWith(
        serverId,
        rejoined.membershipId,
        secondRole.id,
        expect.any(AbortSignal),
      );
      expect(view.group('Roles asignados')).toMatch(label(2));
    });

    it('ignores late name and assignment responses belonging to a replaced incarnation', async () => {
      const fixture = panelFixture();
      const rejoined = {
        ...firstMember,
        membershipId: '00000000-0000-4000-8000-000000000909',
      };
      const names = deferred<ReadonlyMap<string, string>>();
      const assignments = deferred<MemberRolePage>();
      fixture.profileNamesReader.mockReturnValueOnce(names.promise);
      vi.mocked(fixture.adapter.readMemberRoles)
        .mockReturnValueOnce(assignments.promise)
        .mockResolvedValue({
          ...assignmentPage,
          membershipId: rejoined.membershipId,
        });
      vi.mocked(fixture.adapter.listMembers)
        .mockResolvedValueOnce(roster)
        .mockResolvedValueOnce({
          ...roster,
          members: [rejoined],
          nextCursor: 'remaining-members',
        });
      const view = await show(fixture);
      await view.chooseMember(firstMember.membershipId);
      await view.reread('members');
      expect(fixture.profileNamesReader.mock.calls[0][1].aborted).toBe(true);
      expect(
        vi.mocked(fixture.adapter.readMemberRoles).mock.calls[0][3].aborted,
      ).toBe(true);
      await act(async () => {
        names.resolve(new Map([[firstMember.userId, 'Retired name']]));
        assignments.resolve({
          ...assignmentPage,
          permissionPresentation: {
            ...presentation,
            evaluatedAt: '2026-01-01T00:00:00Z',
          },
        });
      });
      expect(view.text()).not.toContain('Retired name');
      expect(view.text()).not.toContain('2026-01-01T00:00:00Z');
      expect(view.group('Miembros')).not.toContain(firstMember.membershipId);
      expect(view.group('Roles asignados')).toMatch(/seleccioná un miembro/i);
      expect(view.disabled(assign)).toBe(true);
      await view.chooseMember(rejoined.membershipId);
      expect(fixture.adapter.readMemberRoles).toHaveBeenNthCalledWith(
        2,
        serverId,
        rejoined.membershipId,
        null,
        expect.any(AbortSignal),
      );
      expect(view.group('Roles asignados')).toMatch(label(1));
      expect(fixture.adapter.assignRole).not.toHaveBeenCalled();
      expect(fixture.adapter.removeRole).not.toHaveBeenCalled();
    });

    it('retires selected-member reads on selection change and ignores the previous member late response', async () => {
      const fixture = panelFixture();
      const old = deferred<MemberRolePage>();
      vi.mocked(fixture.adapter.readMemberRoles).mockReturnValueOnce(
        old.promise,
      );
      const view = await show(fixture);
      await view.chooseMember(firstMember.membershipId);
      await view.chooseMember(secondMember.membershipId);
      expect(
        vi.mocked(fixture.adapter.readMemberRoles).mock.calls[0][3].aborted,
      ).toBe(true);
      await act(async () =>
        old.resolve({
          ...assignmentPage,
          permissionPresentation: {
            ...presentation,
            evaluatedAt: '2026-01-01T00:00:00Z',
          },
        }),
      );
      expect(view.text()).not.toContain('2026-01-01T00:00:00Z');
      expect(fixture.adapter.readMemberRoles).toHaveBeenNthCalledWith(
        2,
        serverId,
        secondMember.membershipId,
        null,
        expect.any(AbortSignal),
      );
    });

    it.each(['server', 'adapter', 'reader', 'login'] as const)(
      'clears selection and retires pending commands on %s replacement',
      async (scope) => {
        const fixture = panelFixture();
        const old = deferred<MemberRoleChangeResult>();
        vi.mocked(fixture.adapter.assignRole).mockReturnValueOnce(old.promise);
        const view = await show(fixture);
        await view.chooseMember(firstMember.membershipId);
        await view.chooseRole(2);
        await view.press(assign);
        const next = panelFixture();
        const replacement = {
          ...fixture,
          adapter: scope === 'adapter' ? next.adapter : fixture.adapter,
          profileNamesReader:
            scope === 'reader'
              ? next.profileNamesReader
              : fixture.profileNamesReader,
        };
        if (scope === 'login')
          await act(async () =>
            setActiveSession({
              ...session,
              identity: { ...session.identity, sessionId: 'replacement-login' },
            }),
          );
        await view.update(
          replacement,
          scope === 'server' ? otherServerId : serverId,
        );
        expect(
          vi.mocked(fixture.adapter.assignRole).mock.calls[0][3].aborted,
        ).toBe(true);
        await act(async () =>
          old.resolve({ ...change, roleId: secondRole.id }),
        );
        expect(view.disabled(assign)).toBe(true);
        expect(view.disabled(remove)).toBe(true);
        expect(view.statuses()).not.toMatch(/(asignación|cambio)\s+confirmad/i);
        expect(view.text()).not.toContain(presentation.evaluatedAt);
      },
    );

    it('preserves selection on token renewal but hides names/assignments on logout', async () => {
      const fixture = panelFixture();
      const view = await show(fixture);
      await view.chooseMember(firstMember.membershipId);
      await view.chooseRole(2);
      await act(async () =>
        setActiveSession({ ...session, accessToken: 'renewed-test-access' }),
      );
      expect(view.disabled(assign)).toBe(false);
      expect(fixture.profileNamesReader).toHaveBeenCalledTimes(1);
      await act(async () => clearActiveSession());
      expect(view.text()).not.toContain('Alex');
      expect(view.text()).not.toContain(presentation.evaluatedAt);
      expect(view.disabled(assign)).toBe(true);
    });

    it('cancels pending member, catalog and name reads on unmount without accepting their late results', async () => {
      const fixture = panelFixture();
      const members = deferred<ServerMemberPage>();
      const roles = deferred<RolePage>();
      vi.mocked(fixture.adapter.listMembers).mockReturnValueOnce(
        members.promise,
      );
      vi.mocked(fixture.adapter.list).mockReturnValueOnce(roles.promise);
      const view = await show(fixture);
      await view.unmount();
      expect(
        vi.mocked(fixture.adapter.listMembers).mock.calls[0][2].aborted,
      ).toBe(true);
      expect(vi.mocked(fixture.adapter.list).mock.calls[0][2].aborted).toBe(
        true,
      );
      await act(async () => {
        members.resolve(roster);
        roles.resolve({ roles: [role], nextCursor: null });
      });
      expect(fixture.profileNamesReader).not.toHaveBeenCalled();
      const names = deferred<ReadonlyMap<string, string>>();
      fixture.profileNamesReader.mockReturnValueOnce(names.promise);
      const reopened = await show(fixture);
      await reopened.unmount();
      expect(fixture.profileNamesReader.mock.calls[0][1].aborted).toBe(true);
      await act(async () =>
        names.resolve(new Map([[firstMember.userId, 'Retired name']])),
      );
    });
  });
}
