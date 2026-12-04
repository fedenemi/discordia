import {
  useMemberRoleAssignments,
  useNamedRoleMembers,
  type NamedRoleMember,
  type ServerRole,
} from '@discordia/shared';
import { useState } from 'react';
import { View } from 'react-native';

import { Avatar, Button, LinkText, ToggleRow } from '../../design/primitives';
import { useTheme } from '../../design/theme';
import { readProfileNames, rolesAdapter } from '../../platform/services';
import { useWorkspaceNavigation } from '../../shell/navigation';
import { Choice, Hint, Notice, Row } from './adminKit';
import { PERMISSION_LABELS, PERMISSION_ORDER, togglePermission } from './adminModel';
import type { RolesModel } from './RolesSection';

type Props = { model: RolesModel };

/**
 * After a conflict or an unconfirmed save the draft is kept, but saving stays
 * blocked until a fresh catalog read shows what the server has now; the user
 * then keeps editing on top of it or takes the saved version.
 */
function Recovery({ model }: Props) {
  const { editor } = model;
  if (!editor.edit.requiresReload && !editor.currentRecovery) return null;
  return (
    <>
      <Hint text="El rol cambió en el servidor. Actualizá antes de volver a guardar." />
      <Button
        variant="ghost"
        label="Consultar roles guardados"
        onPress={editor.refresh}
      />
      <Button
        variant="ghost"
        label="Usar la versión guardada"
        disabled={editor.rebaseDisabled}
        onPress={editor.useSaved}
      />
    </>
  );
}

/** One switch per permission; nothing is sent until "Guardar permisos". */
function Permissions({ model }: Props) {
  const { editor, authority } = model;
  const { edit } = editor;
  const readOnly = authority.authority.ready && !authority.authority.canManageRoles;
  const isAdmin = edit.permissions.includes('administrator');
  const error =
    edit.error?.message ??
    edit.permissionsError ??
    edit.versionError ??
    edit.refreshError?.message;
  return (
    <>
      {PERMISSION_ORDER.map(permission => {
        const impliedByAdmin = isAdmin && permission !== 'administrator';
        return (
          <ToggleRow
            key={permission}
            label={PERMISSION_LABELS[permission]}
            value={impliedByAdmin || edit.permissions.includes(permission)}
            disabled={editor.controlsDisabled || impliedByAdmin || readOnly}
            onChange={granted =>
              edit.setPermissions(togglePermission(edit.permissions, permission, granted))
            }
          />
        );
      })}
      <Notice text={error} />
      <Recovery model={model} />
      {readOnly ? null : (
        <>
          <Button
            label="Guardar permisos"
            busy={editor.busy}
            disabled={!editor.dirty || editor.submitDisabled}
            onPress={() => void edit.submit()}
          />
          <Button
            variant="ghost"
            label="Descartar"
            disabled={!editor.dirty || editor.busy}
            onPress={editor.discardChanges}
          />
        </>
      )}
    </>
  );
}

type MemberRowProps = {
  member: NamedRoleMember;
  role: ServerRole;
  serverId: string;
  index: number;
  onChanged: () => void;
};

/**
 * One member of the role. Removing goes through that member's own assignment
 * owner, which serialises the change and re-reads the member afterwards.
 */
function MemberRow({ member, role, serverId, index, onChanged }: MemberRowProps) {
  const { openProfile } = useWorkspaceNavigation();
  const assignments = useMemberRoleAssignments(
    serverId,
    member.membershipId,
    rolesAdapter,
  );
  const name = member.displayName ?? 'Miembro';
  async function remove() {
    await assignments.removeRole(role.id);
    onChanged();
  }
  return (
    <Row
      index={index}
      title={name}
      detail={assignments.mutationError?.message}
      onPress={() => openProfile(member.userId)}>
      <Avatar name={name} uri={member.avatarUrl} size={24} />
      {!assignments.loaded || assignments.busy || role.isDefault ? null : (
        <LinkText label="Quitar" onPress={() => void remove()} />
      )}
    </Row>
  );
}

function Members({ model, role }: Props & { role: ServerRole }) {
  const members = useNamedRoleMembers(
    model.serverId,
    role.id,
    rolesAdapter,
    readProfileNames,
  );
  if (members.error) {
    return <Notice text={members.error.message} onRetry={() => void members.refresh()} />;
  }
  return (
    <>
      <Hint
        text={
          members.loaded && members.members.length === 0
            ? 'Nadie tiene este rol todavía. Asignalo desde Miembros.'
            : 'Para sumar gente a este rol, asignalo desde Miembros.'
        }
      />
      {members.members.map((member, index) => (
        <MemberRow
          key={member.membershipId}
          member={member}
          role={role}
          index={index}
          serverId={model.serverId}
          onChanged={() => void members.refresh()}
        />
      ))}
      {members.nextCursor ? (
        <Button
          variant="ghost"
          label="Ver más"
          busy={members.loadingMore}
          onPress={() => void members.loadMore()}
        />
      ) : null}
    </>
  );
}

const TABS = [
  { value: 'permissions', label: 'Permisos' },
  { value: 'members', label: 'Miembros' },
] as const;

/** Permissions and members of the role selected in the list. */
export function RoleDetail({ model, role }: Props & { role: ServerRole }) {
  const { spacing } = useTheme();
  const [tab, setTab] = useState<(typeof TABS)[number]['value']>('permissions');
  return (
    <View style={{ gap: spacing.sm, paddingHorizontal: spacing.md }}>
      {model.editor.discardRequested ? (
        <>
          <Notice text="Tenés cambios sin guardar en este rol." />
          <Button
            variant="ghost"
            label="Descartar cambios"
            onPress={model.editor.discardChanges}
          />
        </>
      ) : null}
      <Choice label="Vista del rol" value={tab} options={TABS} onChange={setTab} />
      {tab === 'permissions' ? (
        <Permissions model={model} />
      ) : (
        <Members key={role.id} model={model} role={role} />
      )}
    </View>
  );
}
