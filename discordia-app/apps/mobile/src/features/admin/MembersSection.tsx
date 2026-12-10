import {
  useMemberRoleAssignments,
  useMemberRoleNames,
  useRoleCatalog,
  useServerModeration,
  type MemberRoleName,
  type ModerationMember,
  type ServerRole,
} from '@discordia/shared';
import { useState } from 'react';
import { View } from 'react-native';

import { Avatar, Button, Field, LinkText, ToggleRow } from '../../design/primitives';
import { useTheme } from '../../design/theme';
import {
  moderationAdapter,
  readProfileNames,
  rolesAdapter,
} from '../../platform/services';
import { useWorkspaceNavigation } from '../../shell/navigation';
import { Choice, Heading, Hint, Notice, Row, type AdminSectionProps } from './adminKit';
import { MUTE_DURATIONS, shortDateTime } from './adminModel';

type Moderation = ReturnType<typeof useServerModeration>;

type IntentProps = { moderation: Moderation };

/** Confirm, cancel and (after an unconfirmed write) re-check one command. */
function IntentActions(props: {
  label: string;
  busy: boolean;
  uncertain: boolean;
  onSubmit: () => void;
  onCancel: () => void;
  onReconcile?: () => void;
}) {
  if (props.uncertain && props.onReconcile) {
    return (
      <Button variant="ghost" label="Comprobar resultado" onPress={props.onReconcile} />
    );
  }
  return (
    <>
      <Button
        variant="danger"
        label={props.label}
        busy={props.busy}
        onPress={props.onSubmit}
      />
      <Button variant="ghost" label="Cancelar" onPress={props.onCancel} />
    </>
  );
}

function MuteIntent({ moderation }: IntentProps) {
  const { mute } = moderation;
  if (!mute.selected) return null;
  const revoke = mute.action === 'revoke';
  return (
    <>
      <Heading
        text={`${revoke ? 'Quitar silencio a' : 'Silenciar a'} ${mute.selected.displayName ?? 'este miembro'}`}
      />
      {revoke ? null : (
        <Choice
          label="Duración"
          value={mute.duration}
          options={MUTE_DURATIONS}
          disabled={mute.busy}
          onChange={mute.setDuration}
        />
      )}
      <Notice text={mute.error} />
      <IntentActions
        label={revoke ? 'Quitar silencio' : 'Silenciar'}
        busy={mute.busy}
        uncertain={mute.uncertain}
        onSubmit={() => void mute.submit()}
        onCancel={mute.cancel}
        onReconcile={() => void mute.reconcile()}
      />
    </>
  );
}

function BanIntent({ moderation }: IntentProps) {
  const { ban } = moderation;
  if (!ban.selected) return null;
  return (
    <>
      <Heading text={`Bloquear a ${ban.selected.displayName ?? 'este miembro'}`} />
      <Hint text="Sale del servidor y no puede volver a entrar hasta que lo desbloquees." />
      <Field
        label="Motivo (opcional)"
        value={ban.reason}
        onChangeText={ban.setReason}
        editable={!ban.busy}
      />
      <Notice text={ban.error} />
      <IntentActions
        label="Bloquear"
        busy={ban.busy}
        uncertain={ban.uncertain}
        onSubmit={() => void ban.submit()}
        onCancel={ban.cancel}
        onReconcile={() => void ban.reconcile()}
      />
    </>
  );
}

function KickIntent({ moderation }: IntentProps) {
  const { kick } = moderation;
  if (!kick.selected) return null;
  return (
    <>
      <Heading text={`Expulsar a ${kick.selected.displayName ?? 'este miembro'}`} />
      <Hint text="Sale del servidor; puede volver con una invitación." />
      <Notice text={kick.error} />
      <IntentActions
        label="Expulsar"
        busy={kick.busy}
        uncertain={kick.uncertain}
        onSubmit={() => void kick.submit()}
        onCancel={kick.cancel}
      />
    </>
  );
}

type RolesProps = {
  serverId: string;
  membershipId: string;
  roles: readonly ServerRole[];
};

/**
 * The member's explicit roles as switches. Each change is one request that the
 * shared hook serialises and then reconciles with a fresh read, so the switches
 * always show what Servers holds rather than an optimistic guess.
 */
function MemberRoles({ serverId, membershipId, roles }: RolesProps) {
  const assignments = useMemberRoleAssignments(serverId, membershipId, rolesAdapter);
  if (!assignments.loaded) {
    return assignments.error ? (
      <Notice
        text={assignments.error.message}
        onRetry={() => void assignments.refresh()}
      />
    ) : (
      <Hint text="Cargando roles…" />
    );
  }
  const held = new Set(assignments.assignedRoleIds);
  return (
    <>
      {roles
        .filter(role => !role.isDefault)
        .map(role => (
          <ToggleRow
            key={role.id}
            label={role.name}
            value={held.has(role.id)}
            disabled={assignments.busy || assignments.uncertain}
            onChange={granted =>
              void (granted
                ? assignments.assignRole(role.id)
                : assignments.removeRole(role.id))
            }
          />
        ))}
      <Notice
        text={assignments.mutationError?.message ?? assignments.refreshError?.message}
        onRetry={() => void assignments.refresh()}
      />
    </>
  );
}

type MemberPanelProps = IntentProps & {
  member: ModerationMember;
  serverId: string;
  roles: readonly ServerRole[];
};

function MemberPanel({ member, moderation, serverId, roles }: MemberPanelProps) {
  const { spacing } = useTheme();
  const { openProfile } = useWorkspaceNavigation();
  const muted = member.currentMute;
  return (
    <View style={{ gap: spacing.sm, paddingHorizontal: spacing.md }}>
      <LinkText label="Ver perfil" onPress={() => openProfile(member.userId)} />
      <Heading text="Roles" />
      <MemberRoles serverId={serverId} membershipId={member.membershipId} roles={roles} />
      <Heading text="Sanciones" />
      <LinkText
        label={
          muted
            ? `Quitar silencio (hasta ${shortDateTime(muted.expiresAt)})`
            : 'Silenciar temporalmente'
        }
        onPress={() => moderation.mute.select(member)}
      />
      {moderation.kick.supported ? (
        <LinkText label="Expulsar" onPress={() => moderation.kick.select(member)} />
      ) : null}
      <LinkText label="Bloquear" onPress={() => moderation.ban.select(member)} />
    </View>
  );
}

function memberAvatar(name: MemberRoleName | undefined): string | null {
  return name?.status === 'resolved' ? (name.avatarUrl ?? null) : null;
}

type MemberItemProps = MemberPanelProps & {
  index: number;
  avatarUrl?: string | null;
  open: boolean;
  onToggle: (open: boolean) => void;
};

/** A member row that expands in place into its roles and sanctions. */
function MemberItem({ index, avatarUrl, open, onToggle, ...panel }: MemberItemProps) {
  const name = panel.member.displayName ?? 'Miembro';
  return (
    <View>
      <Row
        index={index}
        title={name}
        detail={panel.member.currentMute ? 'Silenciado' : undefined}
        onPress={() => onToggle(!open)}>
        <Avatar name={name} uri={avatarUrl} size={28} />
      </Row>
      {open ? <MemberPanel {...panel} /> : null}
    </View>
  );
}

/**
 * Members with their roles and sanctions. One sanction is prepared at a time:
 * choosing it shows a confirmation above the list, and the shared gate refuses
 * a second command until the first is confirmed, cancelled or re-checked.
 */
export function MembersSection({ detail, onNavigationChanged }: AdminSectionProps) {
  const moderation = useServerModeration(
    detail.id,
    moderationAdapter,
    true,
    onNavigationChanged,
  );
  const catalog = useRoleCatalog(detail.id, rolesAdapter);
  const [openId, setOpenId] = useState<string>();
  const { members } = moderation;
  const profiles = useMemberRoleNames(
    detail.id,
    members.members,
    readProfileNames,
    rolesAdapter,
  );
  if (!moderation.available) {
    return <Hint text="No tenés permiso para gestionar miembros." />;
  }
  const notice =
    moderation.mute.notice || moderation.ban.notice || moderation.kick.notice;
  return (
    <>
      <MuteIntent moderation={moderation} />
      <BanIntent moderation={moderation} />
      <KickIntent moderation={moderation} />
      {notice ? <Hint text={notice} /> : null}
      <Notice text={members.error?.message} onRetry={() => void members.refresh()} />
      {members.loading && !members.loaded ? <Hint text="Cargando…" /> : null}
      {members.members.map((member, index) => (
        <MemberItem
          key={member.membershipId}
          index={index}
          avatarUrl={memberAvatar(profiles.names.get(member.membershipId))}
          open={openId === member.membershipId}
          onToggle={open => setOpenId(open ? member.membershipId : undefined)}
          member={member}
          moderation={moderation}
          serverId={detail.id}
          roles={catalog.roles}
        />
      ))}
      {members.nextCursor ? (
        <Button
          variant="ghost"
          label="Ver más"
          busy={members.loading}
          onPress={() => void members.loadMore()}
        />
      ) : null}
    </>
  );
}
