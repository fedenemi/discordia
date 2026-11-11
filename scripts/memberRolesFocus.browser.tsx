import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  RoleError,
  setActiveSession,
  type MemberRolesAdapter,
  type RolesAdapter,
  type MemberPermissionPresentation,
} from '@discordia/shared';
import { MemberRolesEntry } from '../apps/web/src/features/servers/MemberRolesEntry';
import {
  role,
  secondRole,
  serverId,
  session,
} from '../packages/shared/src/roles/testFixtures';
import '../apps/web/src/theme.css';

// Only transport is controlled. Real Web components and Shared lifecycle run.
const membershipId = '66666666-6666-4666-8666-666666666666';
const userId = '88888888-8888-4888-8888-888888888888';
const presentation: MemberPermissionPresentation = {
  scope: 'server',
  explicitGrants: role.permissions,
  isOwner: false,
  isAdministrator: false,
  eligibility: {
    ban_members: false,
    connect_voice: true,
    create_invites: true,
    manage_channels: false,
    manage_messages: false,
    manage_roles: false,
    send_messages: true,
    speak: true,
    view_channels: true,
  },
  restrictedPermissions: [],
  muteExpiresAt: null,
  evaluatedAt: '2026-11-11T12:00:00Z',
};
let assignedRoleIds = [role.id];
let accessVersion = 1;
let finishWrite: (outcome: string) => void;
let finishRead: (() => void) | undefined;
let holdRead = false;
const probe = {
  writes: 0,
  reads: 0,
  settleWrite: (outcome: string) => finishWrite(outcome),
  settleRead: () => finishRead?.(),
  replaceSession: () =>
    setActiveSession({
      ...session,
      identity: {
        ...session.identity,
        sessionId: '99999999-9999-4999-8999-999999999999',
      },
    }),
};
Object.assign(window, { memberRolesProbe: probe });
setActiveSession(session);
async function mutate(roleId: string, assigned: boolean) {
  probe.writes += 1;
  const outcome = await new Promise<string>((resolve) => {
    finishWrite = resolve;
  });
  if (outcome === 'rejected') throw new RoleError('forbidden');
  assignedRoleIds = assigned
    ? [...new Set([...assignedRoleIds, roleId])]
    : assignedRoleIds.filter((id) => id !== roleId);
  accessVersion += 1;
  holdRead = true;
  if (outcome === 'uncertain') throw new RoleError('assignment_uncertain');
  return {
    serverId,
    membershipId,
    roleId,
    assigned,
    accessVersion: String(accessVersion),
  };
}
const adapter: RolesAdapter & MemberRolesAdapter = {
  list: async () => ({
    roles: [role, { ...secondRole, name: 'Reader' }],
    nextCursor: null,
  }),
  create: async () => {
    throw new Error('unused');
  },
  replacePermissions: async () => {
    throw new Error('unused');
  },
  selectDefault: async () => {
    throw new Error('unused');
  },
  delete: async () => {
    throw new Error('unused');
  },
  listMembers: async () => ({
    serverId,
    accessVersion: String(accessVersion),
    members: [{ membershipId, userId }],
    nextCursor: null,
  }),
  readMemberRoles: async () => {
    probe.reads += 1;
    if (holdRead) {
      holdRead = false;
      await new Promise<void>((resolve) => {
        finishRead = resolve;
      });
    }
    return {
      serverId,
      membershipId,
      userId,
      accessVersion: String(accessVersion),
      assignedRoleIds,
      permissionPresentation: presentation,
      nextCursor: null,
    };
  },
  assignRole: async (_server, _member, id) => mutate(id, true),
  removeRole: async (_server, _member, id) => mutate(id, false),
};
const profileNamesReader = async (ids: readonly string[]) =>
  new Map(ids.map((id) => [id, 'Alex']));
function Fixture() {
  const [visible, setVisible] = useState(true);
  const inline = new URLSearchParams(location.search).has('inline');
  return (
    <>
      <button onClick={() => setVisible(!visible)}>Other section</button>
      <div hidden={!visible}>
        <MemberRolesEntry
          serverId={serverId}
          adapter={adapter}
          profileNamesReader={profileNamesReader}
          inline={inline}
        />
      </div>
      <button>After directory</button>
    </>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
