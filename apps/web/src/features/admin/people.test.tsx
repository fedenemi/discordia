import {
  clearActiveSession,
  RoleError,
  setActiveSession,
  setAuthenticatedUser,
  type ModerationAdapter,
  type ModerationReport,
  type ServerBan,
  type ServerChannel,
  type ServerDetail,
  type ServerRole,
} from '@discordia/shared';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SignedIn } from '../../app/SignedIn';
import {
  createLocalWorkspaceServices,
  type AdminServices,
  type WorkspaceServices,
} from '../../platform/services';
import { user } from '../../test/user';
import { ChannelPermissionsDialog } from './ChannelPermissionsDialog';
import { togglePermission } from './sections/people/labels';
import { MembersSection } from './sections/people/MembersSection';
import {
  AuditSection,
  ModerationSection,
} from './sections/people/ModerationSection';
import { RolesSection } from './sections/people/RolesSection';
import { PEOPLE_SECTIONS } from './sectionsPeople';

const id = (n: number) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
const SERVER = id(1);
const ME = id(2);
const OTHER = id(3);
const MEMBERSHIP = id(4);
const CHANNEL = id(5);
const wait = { timeout: 3000 };

const channel: ServerChannel = {
  id: CHANNEL,
  name: 'general',
  kind: 'text',
  position: 0,
  version: 1,
};
const server: ServerDetail = {
  id: SERVER,
  name: 'Ajedrez',
  ownerMembershipId: id(9),
  orderVersion: '1',
  categories: [],
  channels: [channel],
};

function role(n: number, name: string, extra: Partial<ServerRole> = {}) {
  return {
    id: id(n),
    serverId: SERVER,
    name,
    permissions: ['view_channels'],
    hierarchyPosition: n - 5,
    version: 1,
    isDefault: false,
    ...extra,
  } as ServerRole;
}

const presentation = {
  scope: 'server',
  explicitGrants: [],
  isOwner: false,
  isAdministrator: false,
  eligibility: {},
  restrictedPermissions: [],
  muteExpiresAt: null,
  evaluatedAt: '2026-11-17T10:00:00.000000Z',
};

/** Roster, role members and one member's assignments. */
function fakeMemberRoles() {
  let assigned = [id(7)];
  return {
    listMembers: vi.fn(async (...args: unknown[]) =>
      // Role members take a role id before the cursor; the roster does not.
      typeof args[1] === 'string' && args.length === 4
        ? {
            members: [{ membershipId: MEMBERSHIP, userId: OTHER }],
            nextCursor: null,
          }
        : {
            serverId: SERVER,
            accessVersion: '1',
            members: [{ membershipId: MEMBERSHIP, userId: OTHER }],
            nextCursor: null,
          },
    ),
    readMemberRoles: vi.fn(async () => ({
      serverId: SERVER,
      membershipId: MEMBERSHIP,
      userId: OTHER,
      accessVersion: '1',
      assignedRoleIds: assigned,
      permissionPresentation: presentation,
      nextCursor: null,
    })),
    assignRole: vi.fn(async (_s: string, _m: string, roleId: string) => {
      assigned = [...assigned, roleId];
      return {
        serverId: SERVER,
        membershipId: MEMBERSHIP,
        roleId,
        assigned: true,
        accessVersion: '2',
      };
    }),
    removeRole: vi.fn(async (_s: string, _m: string, roleId: string) => {
      assigned = assigned.filter((item) => item !== roleId);
      return {
        serverId: SERVER,
        membershipId: MEMBERSHIP,
        roleId,
        assigned: false,
        accessVersion: '2',
      };
    }),
  };
}

/** A small in-memory Servers: enough state for the screens to read back. */
function fakeRoles() {
  let roles = [
    role(6, 'Mods'),
    role(7, 'Jugadores'),
    role(5, 'Todos', { isDefault: true }),
  ];
  const page = () => ({ roles, accessVersion: '1', nextCursor: null });
  return {
    list: vi.fn(async () => page()),
    create: vi.fn(async (_s: string, input: { name: string }) => {
      const created = role(8, input.name);
      roles = [...roles, created];
      return created;
    }),
    selectDefault: vi.fn(async () => roles[0]),
    replacePermissions: vi.fn(
      async (_s: string, roleId: string, input: { permissions: string[] }) => {
        const current = roles.find((item) => item.id === roleId)!;
        const next = {
          ...current,
          permissions: input.permissions,
          version: current.version + 1,
        } as ServerRole;
        roles = roles.map((item) => (item.id === roleId ? next : item));
        return next;
      },
    ),
    reorder: vi.fn(async () => ({ role: roles[0], accessVersion: '2' })),
    delete: vi.fn(async (_s: string, input: { roleId: string }) => {
      roles = roles.filter((item) => item.id !== input.roleId);
    }),
    ...fakeMemberRoles(),
  };
}

const ban: ServerBan = {
  id: id(6),
  serverId: SERVER,
  userId: OTHER,
  actorId: ME,
  requestId: id(7),
  reason: 'Spam',
  createdAt: '2026-11-17T10:00:00Z',
  revokedAt: null,
  revokedBy: null,
};
const report: ModerationReport = {
  id: id(8),
  serverId: SERVER,
  reporterUserId: ME,
  requestId: id(7),
  target: { type: 'user', userId: OTHER },
  reason: 'Insulta en el canal',
  status: 'pending',
  createdAt: '2026-11-17T10:00:00Z',
  resolvedAt: null,
  resolvedByUserId: null,
};

const auditPage = {
  serverId: SERVER,
  entries: [
    {
      id: id(9),
      action: 'user_banned',
      actorUserId: ME,
      targetUserId: OTHER,
      occurredAt: '2026-11-17T10:00:00Z',
      channelId: null,
      messageId: null,
    },
  ],
  nextCursor: null,
};

function fakeModeration(overrides: Partial<ModerationAdapter> = {}) {
  const adapter = {
    list: vi.fn(async () => ({
      serverId: SERVER,
      accessVersion: '1',
      members: [{ membershipId: MEMBERSHIP, userId: OTHER, currentMute: null }],
      nextCursor: null,
    })),
    names: vi.fn(
      async () =>
        new Map([
          [OTHER, 'Beto'],
          [ME, 'Ana'],
        ]),
    ),
    listBans: vi.fn(async () => ({
      serverId: SERVER,
      bans: [ban],
      nextCursor: null,
    })),
    revokeBan: vi.fn(async () => ({
      ...ban,
      revokedAt: '2026-11-17T11:00:00Z',
      revokedBy: ME,
    })),
    listReports: vi.fn(async () => ({
      serverId: SERVER,
      reports: [report],
      nextCursor: null,
    })),
    resolveReport: vi.fn(async (_s: string, _r: string, status: string) => ({
      ...report,
      status,
      resolvedAt: '2026-11-17T11:00:00Z',
      resolvedByUserId: ME,
    })),
    listAudit: vi.fn(async () => auditPage),
    ban: vi.fn(),
    current: vi.fn(),
    applyMute: vi.fn(),
    currentMute: vi.fn(),
    revokeMute: vi.fn(),
    ...overrides,
  };
  return adapter as unknown as ModerationAdapter & typeof adapter;
}

function fakeOverrides() {
  let stored = {
    serverId: SERVER,
    channelId: CHANNEL,
    roleId: id(6),
    allow: [] as string[],
    deny: [] as string[],
    version: '1',
    accessVersion: '1',
  };
  return {
    read: vi.fn(async (scope: { roleId: string }) => ({
      ...stored,
      roleId: scope.roleId,
    })),
    replace: vi.fn(
      async (
        scope: { roleId: string },
        input: { allow: string[]; deny: string[] },
      ) => {
        stored = { ...stored, ...input, roleId: scope.roleId, version: '2' };
        return stored;
      },
    ),
  };
}

function setup(overrides: {
  roles?: ReturnType<typeof fakeRoles>;
  moderation?: ModerationAdapter;
  overridesAdapter?: ReturnType<typeof fakeOverrides>;
}) {
  const roles = overrides.roles ?? fakeRoles();
  const admin = {
    roles,
    overrides: overrides.overridesAdapter ?? fakeOverrides(),
    transfers: {},
    invitations: {},
  } as unknown as AdminServices;
  const services: WorkspaceServices = {
    ...createLocalWorkspaceServices(),
    moderation: overrides.moderation,
    profileNames: async () => new Map([[OTHER, 'Beto']]),
  };
  const props = {
    server,
    admin,
    onRefresh: vi.fn(),
    onClose: vi.fn(),
  };
  return { roles, admin, services, props };
}

function mount(node: React.ReactNode, services: WorkspaceServices) {
  act(() => {
    setActiveSession({
      accessToken: 'a.b.c',
      tokenType: 'Bearer',
      accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
      sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      identity: { userId: ME, sessionId: 'x1', isStaff: false },
    });
    setAuthenticatedUser({ email: 'ana@example.com', displayName: 'Ana' });
  });
  return render(
    <SignedIn
      services={services}
      readPlatformStatus={async () => {
        throw new Error('platform_status_unavailable');
      }}
    >
      {node}
    </SignedIn>,
  );
}

afterEach(() => act(() => clearActiveSession()));

describe('people helpers', () => {
  it('registers the four sections in order', () => {
    expect(PEOPLE_SECTIONS.map((section) => section.id)).toEqual([
      'roles',
      'members',
      'moderation',
      'audit',
    ]);
  });

  it('toggles one permission in a grant list', () => {
    expect(togglePermission(['speak'], 'send_messages')).toEqual([
      'speak',
      'send_messages',
    ]);
    expect(togglePermission(['speak'], 'speak')).toEqual([]);
  });
});

describe('roles', () => {
  it('lists the hierarchy and creates a role', async () => {
    const { roles, services, props } = setup({});
    mount(<RolesSection {...props} />, services);
    const list = within(
      await screen.findByRole('list', { name: 'Roles' }, wait),
    );
    expect(await list.findByText('Mods', undefined, wait)).toBeInTheDocument();
    expect(list.getByText(/predeterminado/)).toBeInTheDocument();

    await user.type(screen.getByLabelText('Nuevo rol'), 'Árbitros');
    await user.click(screen.getByRole('button', { name: 'Crear rol' }));
    await waitFor(
      () =>
        expect(roles.create).toHaveBeenCalledWith(
          SERVER,
          { name: 'Árbitros' },
          expect.anything(),
        ),
      wait,
    );
    expect(
      await list.findByText('Árbitros', undefined, wait),
    ).toBeInTheDocument();
  });

  it('edits and saves the permissions of the selected role', async () => {
    const { roles, services, props } = setup({});
    mount(<RolesSection {...props} />, services);
    await user.click(await screen.findByRole('button', { name: 'Mods' }, wait));
    const toggle = await screen.findByRole('switch', {
      name: 'Enviar mensajes',
    });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('button', { name: 'Guardar permisos' }));
    await waitFor(
      () =>
        expect(roles.replacePermissions).toHaveBeenCalledWith(
          SERVER,
          id(6),
          expect.objectContaining({
            permissions: expect.arrayContaining(['send_messages']),
            version: 1,
          }),
          expect.anything(),
        ),
      wait,
    );
  });

  it('checks and disables all other permissions while Administrador is enabled', async () => {
    const { services, props } = setup({});
    mount(<RolesSection {...props} />, services);
    await user.click(await screen.findByRole('button', { name: 'Mods' }, wait));
    const admin = await screen.findByRole('switch', { name: 'Administrador' });
    const send = screen.getByRole('switch', { name: 'Enviar mensajes' });
    expect(send).toHaveAttribute('aria-checked', 'false');
    expect(send).toBeEnabled();

    await user.click(admin);
    expect(admin).toHaveAttribute('aria-checked', 'true');
    expect(send).toHaveAttribute('aria-checked', 'true');
    expect(send).toBeDisabled();

    await user.click(admin);
    expect(admin).toHaveAttribute('aria-checked', 'false');
    expect(send).toHaveAttribute('aria-checked', 'false');
    expect(send).toBeEnabled();
  });

  it('deletes a role only after its name is typed', async () => {
    const { roles, services, props } = setup({});
    mount(<RolesSection {...props} />, services);
    await user.click(
      await screen.findByRole('button', { name: 'Eliminar Jugadores' }, wait),
    );
    const dialog = within(
      await screen.findByRole('dialog', { name: 'Eliminar Jugadores' }),
    );
    const confirm = dialog.getByRole('button', { name: 'Eliminar rol' });
    expect(confirm).toBeDisabled();
    await user.type(dialog.getByLabelText(/para confirmar/), 'Jugadores');
    await user.click(confirm);
    await waitFor(() => expect(roles.delete).toHaveBeenCalled(), wait);
  });

  it('previews a dragged role and clears the preview when the drag ends', async () => {
    const { services, props } = setup({});
    mount(<RolesSection {...props} />, services);
    const row = async (name: string) =>
      (await screen.findByRole('button', { name }, wait)).closest('li')!;
    const dragged = await row('Jugadores');
    const target = await row('Mods');
    const dataTransfer = {
      data: new Map<string, string>(),
      effectAllowed: '',
      setData(type: string, value: string) {
        this.data.set(type, value);
      },
      getData(type: string) {
        return this.data.get(type) ?? '';
      },
    };
    expect(dragged).toHaveAttribute('draggable', 'true');
    fireEvent.dragStart(dragged, { dataTransfer });
    expect(dragged).toHaveClass('is-dragging');
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.dragLeave(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });
    expect(dragged).not.toHaveClass('is-dragging');
    fireEvent.dragStart(dragged, { dataTransfer });
    fireEvent.dragEnd(dragged, { dataTransfer });
    expect(dragged).not.toHaveClass('is-dragging');
  });

  it('shows why the catalog could not be read', async () => {
    const roles = fakeRoles();
    roles.list.mockRejectedValue(new RoleError('service_unavailable'));
    const { services, props } = setup({ roles });
    mount(<RolesSection {...props} />, services);
    expect(
      (
        await screen.findAllByText(
          /no está disponible temporalmente/,
          undefined,
          wait,
        )
      ).length,
    ).toBeGreaterThan(0);
  });
});

describe('members', () => {
  it('shows a member, their roles, and assigns another', async () => {
    const { roles, services, props } = setup({ moderation: fakeModeration() });
    mount(<MembersSection {...props} />, services);
    await user.click(await screen.findByRole('button', { name: 'Beto' }, wait));
    const mods = await screen.findByRole('button', { name: 'Mods' }, wait);
    expect(mods).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Jugadores' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(mods);
    await waitFor(
      () =>
        expect(roles.assignRole).toHaveBeenCalledWith(
          SERVER,
          MEMBERSHIP,
          id(6),
          expect.anything(),
        ),
      wait,
    );
    expect(
      await screen.findByRole('button', { name: 'Banear' }, wait),
    ).toBeEnabled();
  });

  it('opens the ban confirmation for a member', async () => {
    const { services, props } = setup({ moderation: fakeModeration() });
    mount(<MembersSection {...props} />, services);
    await user.click(await screen.findByRole('button', { name: 'Beto' }, wait));
    await user.click(
      await screen.findByRole('button', { name: 'Banear' }, wait),
    );
    expect(
      await screen.findByRole('dialog', { name: 'Banear a Beto' }),
    ).toBeInTheDocument();
  });

  it('offers a retry when the roster fails', async () => {
    const roles = fakeRoles();
    roles.listMembers.mockRejectedValue(new RoleError('service_unavailable'));
    const { services, props } = setup({ roles });
    mount(<MembersSection {...props} />, services);
    expect(
      await screen.findByRole('button', { name: 'Reintentar' }, wait),
    ).toBeInTheDocument();
  });
});

describe('moderation', () => {
  it('resolves a report after confirmation', async () => {
    const moderation = fakeModeration();
    const { services, props } = setup({ moderation });
    mount(<ModerationSection {...props} />, services);
    expect(
      await screen.findByText('Insulta en el canal', undefined, wait),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Marcar revisado' }));
    await user.click(await screen.findByRole('button', { name: 'Confirmar' }));
    await waitFor(
      () =>
        expect(moderation.resolveReport).toHaveBeenCalledWith(
          SERVER,
          report.id,
          'reviewed',
          expect.anything(),
        ),
      wait,
    );
  });

  it('lifts a ban from the bans tab', async () => {
    const moderation = fakeModeration();
    const { services, props } = setup({ moderation });
    mount(<ModerationSection {...props} />, services);
    await user.click(screen.getByRole('radio', { name: 'Baneos' }));
    await user.click(
      await screen.findByRole('button', { name: 'Levantar' }, wait),
    );
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: 'Levantar baneo' }));
    await waitFor(() => expect(moderation.revokeBan).toHaveBeenCalled(), wait);
  });

  it('explains missing moderation and failing reports', async () => {
    const { services, props } = setup({});
    const { unmount } = mount(<ModerationSection {...props} />, services);
    expect(
      screen.getByText(/no está disponible en esta instalación/),
    ).toBeInTheDocument();
    unmount();

    const failing = fakeModeration({
      listReports: vi.fn(async () => {
        throw new Error('offline');
      }),
    });
    const second = setup({ moderation: failing });
    mount(<ModerationSection {...second.props} />, second.services);
    expect(
      await screen.findByRole('button', { name: 'Reintentar' }, wait),
    ).toBeInTheDocument();
  });
});

describe('audit log', () => {
  it('lists who did what to whom', async () => {
    const { services, props } = setup({ moderation: fakeModeration() });
    mount(<AuditSection {...props} />, services);
    expect(
      await screen.findByText('Usuario baneado', undefined, wait),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(/Ana → Beto/, undefined, wait),
    ).toBeInTheDocument();
  });

  it('offers a retry when the log fails', async () => {
    const moderation = fakeModeration({
      listAudit: vi.fn(async () => {
        throw new Error('offline');
      }),
    });
    const { services, props } = setup({ moderation });
    mount(<AuditSection {...props} />, services);
    expect(
      await screen.findByRole('button', { name: 'Reintentar' }, wait),
    ).toBeInTheDocument();
  });
});

describe('channel permission overrides', () => {
  it('denies a permission for a role and saves it', async () => {
    const overridesAdapter = fakeOverrides();
    const { services, props } = setup({ overridesAdapter });
    mount(<ChannelPermissionsDialog {...props} channel={channel} />, services);
    const group = await screen.findByRole(
      'radiogroup',
      { name: 'Enviar mensajes' },
      wait,
    );
    await user.click(within(group).getByRole('radio', { name: 'Denegar' }));
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(
      () =>
        expect(overridesAdapter.replace).toHaveBeenCalledWith(
          expect.objectContaining({ channelId: CHANNEL }),
          expect.objectContaining({ deny: ['send_messages'], version: '1' }),
          expect.anything(),
        ),
      wait,
    );
  });

  it('shows a refused read instead of the editor', async () => {
    const overridesAdapter = fakeOverrides();
    overridesAdapter.read.mockRejectedValue(new RoleError('forbidden'));
    const { services, props } = setup({ overridesAdapter });
    mount(<ChannelPermissionsDialog {...props} channel={channel} />, services);
    expect(
      await screen.findByText(/No tenés permiso/, undefined, wait),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Guardar' })).toBeNull();
  });
});
