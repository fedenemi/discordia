import {
  useMemberRoleAssignments,
  useMemberRoleNames,
  useRoleCatalog,
  useRoleManagementMembers,
  useServerModeration,
  type MemberRoleName,
  type ModerationAdapter,
  type ServerMemberRef,
  type ServerRole,
} from '@discordia/shared';
import { AnimatePresence, motion } from 'motion/react';
import { useState } from 'react';

import { useServices } from '../../../../app/SignedIn';
import { Avatar, Button, Skeleton } from '../../../../design/primitives';
import { usePeople } from '../../../social/people';
import type { AdminSectionProps } from '../../ServerSettings';
import {
  ModerationDialogs,
  moderationNotice,
  Retry,
  type Moderation,
} from './MemberActions';
import type { RolesGateway } from './RolesSection';
import './people.css';

function displayName(name: MemberRoleName | undefined): string {
  return name?.status === 'resolved' ? name.displayName : 'Miembro';
}

function memberAvatar(name: MemberRoleName | undefined): string | null {
  return name?.status === 'resolved' ? (name.avatarUrl ?? null) : null;
}

type RolesProps = {
  serverId: string;
  member: ServerMemberRef;
  roles: readonly ServerRole[];
  adapter: RolesGateway;
};

/**
 * A member's roles as toggle chips. Each press is one assignment change; the
 * shared owner serialises them and re-reads the member, so a chip shows the
 * confirmed state, never an optimistic one.
 */
function MemberRoles({ serverId, member, roles, adapter }: RolesProps) {
  const assignments = useMemberRoleAssignments(
    serverId,
    member.membershipId,
    adapter,
  );
  if (!assignments.loaded) {
    return assignments.error ? (
      <p className="admin-error" role="alert">
        {assignments.error.message}
      </p>
    ) : (
      <Skeleton width="40%" />
    );
  }
  const assigned = new Set(assignments.assignedRoleIds);
  return (
    <div className="people-chips" role="group" aria-label="Roles del miembro">
      {roles.map((role) => (
        <button
          key={role.id}
          type="button"
          className="people-chip"
          aria-pressed={assigned.has(role.id)}
          disabled={assignments.busy || assignments.uncertain}
          onClick={() =>
            void (assigned.has(role.id)
              ? assignments.removeRole(role.id)
              : assignments.assignRole(role.id))
          }
        >
          {role.name}
        </button>
      ))}
      {assignments.mutationError ? (
        <span className="admin-error" role="alert">
          {assignments.mutationError.message}
        </span>
      ) : null}
      {assignments.uncertain ? (
        <Button variant="ghost" onClick={() => void assignments.refresh()}>
          Comprobar
        </Button>
      ) : null}
    </div>
  );
}

type ActionsProps = { member: ServerMemberRef; moderation: Moderation };

/**
 * Mute, kick and ban for one member. They need the moderation roster's view of
 * the member (its name and current mute); if moderation is not available to
 * this user the row simply has no actions, and the server would refuse anyway.
 */
function MemberModeration({ member, moderation }: ActionsProps) {
  const target = moderation.members.members.find(
    (item) => item.membershipId === member.membershipId,
  );
  if (!moderation.available || !target) return null;
  return (
    <div className="admin-toolbar">
      <Button variant="ghost" onClick={() => moderation.mute.select(target)}>
        {target.currentMute ? 'Quitar silencio' : 'Silenciar'}
      </Button>
      {moderation.kick.supported ? (
        <Button variant="ghost" onClick={() => moderation.kick.select(target)}>
          Expulsar
        </Button>
      ) : null}
      <Button variant="danger" onClick={() => moderation.ban.select(target)}>
        Banear
      </Button>
    </div>
  );
}

type RowProps = RolesProps & {
  name: string;
  avatarUrl?: string | null;
  open: boolean;
  onToggle: () => void;
  moderation?: Moderation;
};

function MemberRow({
  name,
  avatarUrl,
  open,
  onToggle,
  moderation,
  ...roles
}: RowProps) {
  const { openProfile } = usePeople();
  const { member } = roles;
  return (
    <motion.li layout className="people-member">
      <div className="admin-row">
        <Avatar name={name} src={avatarUrl} size={24} />
        <button
          type="button"
          className="admin-row__grow people-link"
          aria-expanded={open}
          onClick={onToggle}
        >
          {name}
        </button>
        <Button variant="ghost" onClick={() => openProfile(member.userId)}>
          Perfil
        </Button>
      </div>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            className="people-member__body"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
          >
            <MemberRoles {...roles} />
            {moderation ? (
              <MemberModeration member={member} moderation={moderation} />
            ) : null}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </motion.li>
  );
}

type RosterProps = {
  serverId: string;
  adapter: RolesGateway;
  moderation?: Moderation;
};

/** The server's members, their display names and the roles to offer. */
function useRoster(serverId: string, adapter: RolesGateway) {
  const { profileNames } = useServices();
  const roster = useRoleManagementMembers(serverId, adapter);
  const names = useMemberRoleNames(
    serverId,
    roster.members,
    profileNames,
    adapter,
  );
  const catalog = useRoleCatalog(serverId, adapter);
  return { roster, names, catalog };
}

/** The paged member list; one member at a time is expanded. */
function Roster({ serverId, adapter, moderation }: RosterProps) {
  const { roster, names, catalog } = useRoster(serverId, adapter);
  const [open, setOpen] = useState<string>();
  if (roster.error && !roster.loaded) {
    if (roster.error.code === 'forbidden') {
      return (
        <p className="admin-hint" role="status">
          No tenés permiso para ver o gestionar los miembros de este servidor.
        </p>
      );
    }
    return (
      <Retry
        text={roster.error.message}
        onRetry={() => void roster.refresh()}
      />
    );
  }
  if (!roster.loaded) return <Skeleton width="60%" />;
  return (
    <>
      <ul className="admin-list" aria-label="Miembros">
        {roster.members.map((member) => (
          <MemberRow
            key={member.membershipId}
            serverId={serverId}
            adapter={adapter}
            member={member}
            roles={catalog.roles}
            name={displayName(names.names.get(member.membershipId))}
            avatarUrl={memberAvatar(names.names.get(member.membershipId))}
            open={open === member.membershipId}
            onToggle={() =>
              setOpen(
                open === member.membershipId ? undefined : member.membershipId,
              )
            }
            moderation={moderation}
          />
        ))}
      </ul>
      {roster.hasMore ? (
        <Button
          variant="ghost"
          busy={roster.loadingMore}
          onClick={() => void roster.loadMore()}
        >
          Ver más miembros
        </Button>
      ) : null}
    </>
  );
}

type ModeratedProps = AdminSectionProps & {
  moderationAdapter: ModerationAdapter;
};

function ModeratedRoster({
  server,
  admin,
  onRefresh,
  moderationAdapter,
}: ModeratedProps) {
  const moderation = useServerModeration(
    server.id,
    moderationAdapter,
    true,
    onRefresh,
  );
  const notice = moderationNotice(moderation);
  return (
    <>
      {notice ? (
        <p className="admin-hint" role="status">
          {notice}
        </p>
      ) : null}
      <Roster
        serverId={server.id}
        adapter={admin.roles}
        moderation={moderation}
      />
      <ModerationDialogs moderation={moderation} />
    </>
  );
}

/**
 * Members: who is in the server, their roles, and the moderation actions this
 * user may take. Expanding a member reads that member's roles on demand, so a
 * long list does not trigger one request per row.
 */
export function MembersSection(props: AdminSectionProps) {
  const { moderation } = useServices();
  return (
    <div className="admin-stack">
      {moderation ? (
        <ModeratedRoster {...props} moderationAdapter={moderation} />
      ) : (
        <Roster serverId={props.server.id} adapter={props.admin.roles} />
      )}
    </div>
  );
}
