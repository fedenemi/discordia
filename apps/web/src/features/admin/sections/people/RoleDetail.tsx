import {
  useMemberRoleAssignments,
  useNamedRoleMembers,
  type NamedRoleMember,
  type ServerRole,
} from '@discordia/shared';
import { AnimatePresence, motion } from 'motion/react';
import { useState } from 'react';

import { useServices } from '../../../../app/SignedIn';
import { riseIn, spring } from '../../../../design/motion';
import { Avatar, Button, Segmented } from '../../../../design/primitives';
import { usePeople } from '../../../social/people';
import { Retry } from './MemberActions';
import { PERMISSION_ORDER, PERMISSION_TEXT, togglePermission } from './labels';
import type { RolesGateway, RolesModel } from './RolesSection';

type Props = { model: RolesModel };

/** Animated on/off control with the switch role. */
function Toggle(props: {
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.checked}
      aria-label={props.label}
      className="people-switch"
      disabled={props.disabled}
      onClick={props.onChange}
    >
      <motion.span
        layout
        transition={spring('snappy')}
        className="people-switch__thumb"
      />
    </button>
  );
}

/**
 * After a conflict or an unconfirmed save the draft is kept, but saving stays
 * blocked until a fresh catalog read shows what the server has now; the user
 * then chooses to keep editing on top of it or to take the saved version.
 */
function Recovery({ model }: Props) {
  const { editor } = model;
  if (!editor.edit.requiresReload && !editor.currentRecovery) return null;
  return (
    <div className="admin-toolbar" role="status">
      <span className="admin-hint">
        El rol cambió en el servidor. Actualizá antes de volver a guardar.
      </span>
      <Button variant="ghost" onClick={editor.refresh}>
        Consultar roles guardados
      </Button>
      <Button
        variant="ghost"
        disabled={editor.rebaseDisabled}
        onClick={editor.useSaved}
      >
        Usar la versión guardada
      </Button>
    </div>
  );
}

function PermissionRows({ model }: Props) {
  const { editor, authority } = model;
  const { edit } = editor;
  const readOnly =
    authority.authority.ready && !authority.authority.canManageRoles;
  const isAdmin = edit.permissions.includes('administrator');
  return (
    <ul className="admin-list" aria-label="Permisos del rol">
      {PERMISSION_ORDER.map((permission) => {
        const impliedByAdmin = isAdmin && permission !== 'administrator';
        return (
          <li key={permission} className="admin-row people-permission">
            <span className="admin-row__grow">
              <strong>{PERMISSION_TEXT[permission].label}</strong>
              <small>{PERMISSION_TEXT[permission].description}</small>
            </span>
            <Toggle
              label={PERMISSION_TEXT[permission].label}
              checked={impliedByAdmin || edit.permissions.includes(permission)}
              disabled={editor.controlsDisabled || impliedByAdmin || readOnly}
              onChange={() =>
                edit.setPermissions(
                  togglePermission(edit.permissions, permission),
                )
              }
            />
          </li>
        );
      })}
    </ul>
  );
}

function Permissions({ model }: Props) {
  const { editor, authority } = model;
  const { edit } = editor;
  const readOnly =
    authority.authority.ready && !authority.authority.canManageRoles;
  const error =
    edit.error?.message ??
    edit.permissionsError ??
    edit.versionError ??
    edit.refreshError?.message;
  return (
    <div className="admin-stack">
      <PermissionRows model={model} />
      {error ? (
        <p className="admin-error" role="alert">
          {error}
        </p>
      ) : null}
      <Recovery model={model} />
      {readOnly ? null : (
        <div className="admin-toolbar">
          <Button
            variant="ghost"
            disabled={!editor.dirty || editor.busy}
            onClick={editor.discardChanges}
          >
            Descartar
          </Button>
          <Button
            busy={editor.busy}
            disabled={!editor.dirty || editor.submitDisabled}
            onClick={() => void edit.submit()}
          >
            Guardar permisos
          </Button>
        </div>
      )}
    </div>
  );
}

type MemberRowProps = {
  member: NamedRoleMember;
  role: ServerRole;
  serverId: string;
  adapter: RolesGateway;
  onChanged: () => void;
};

/**
 * One member of the role. Removing goes through that member's own assignment
 * owner, which serialises the change and re-reads the member afterwards.
 */
function MemberRow(props: MemberRowProps) {
  const { member, role, serverId, adapter, onChanged } = props;
  const { openProfile } = usePeople();
  const assignments = useMemberRoleAssignments(
    serverId,
    member.membershipId,
    adapter,
  );
  const name = member.displayName ?? 'Miembro';
  async function remove() {
    await assignments.removeRole(role.id);
    onChanged();
  }
  return (
    <motion.li
      className="admin-row"
      variants={riseIn}
      initial="hidden"
      animate="visible"
      exit="exit"
      layout
    >
      <Avatar name={name} src={member.avatarUrl} size={24} />
      <button
        type="button"
        className="admin-row__grow people-link"
        onClick={() => openProfile(member.userId)}
      >
        {name}
      </button>
      {assignments.mutationError ? (
        <span className="admin-error" role="alert">
          {assignments.mutationError.message}
        </span>
      ) : null}
      <Button
        variant="ghost"
        busy={assignments.busy}
        disabled={!assignments.loaded || role.isDefault}
        onClick={() => void remove()}
      >
        Quitar
      </Button>
    </motion.li>
  );
}

function Members({ model, role }: Props & { role: ServerRole }) {
  const { profileNames } = useServices();
  const members = useNamedRoleMembers(
    model.serverId,
    role.id,
    model.adapter,
    profileNames,
  );
  if (members.error) {
    return (
      <Retry
        text={members.error.message}
        onRetry={() => void members.refresh()}
      />
    );
  }
  return (
    <div className="admin-stack">
      <p className="admin-hint">
        {members.loaded && members.members.length === 0
          ? 'Nadie tiene este rol todavía. Asignalo desde Miembros.'
          : 'Para sumar gente a este rol, asignalo desde Miembros.'}
      </p>
      <ul className="admin-list" aria-label={`Miembros con ${role.name}`}>
        <AnimatePresence initial={false}>
          {members.members.map((member) => (
            <MemberRow
              key={member.membershipId}
              member={member}
              role={role}
              serverId={model.serverId}
              adapter={model.adapter}
              onChanged={() => void members.refresh()}
            />
          ))}
        </AnimatePresence>
      </ul>
      {members.nextCursor ? (
        <Button
          variant="ghost"
          busy={members.loadingMore}
          onClick={() => void members.loadMore()}
        >
          Ver más
        </Button>
      ) : null}
    </div>
  );
}

const TABS = [
  { value: 'permissions', label: 'Permisos' },
  { value: 'members', label: 'Miembros' },
] as const;

/** Confirmation shown when another role is chosen with unsaved changes. */
function DiscardPrompt({ model }: Props) {
  if (!model.editor.discardRequested) return null;
  return (
    <div className="admin-toolbar" role="alert">
      <span className="admin-error">
        Tenés cambios sin guardar en este rol.
      </span>
      <Button variant="ghost" onClick={model.editor.discardChanges}>
        Descartar cambios
      </Button>
    </div>
  );
}

/** Permissions and members of the role selected in the list. */
export function RoleDetail({ model }: Props) {
  const [tab, setTab] = useState<(typeof TABS)[number]['value']>('permissions');
  const role = model.editor.selected;
  if (!role) {
    return (
      <p className="admin-hint people-detail">
        Elegí un rol para ver sus permisos y sus miembros.
      </p>
    );
  }
  return (
    <section className="admin-stack people-detail" aria-label={role.name}>
      <h2 className="people-title">{role.name}</h2>
      <DiscardPrompt model={model} />
      <Segmented
        label="Vista del rol"
        value={tab}
        options={TABS}
        onChange={setTab}
      />
      {tab === 'permissions' ? (
        <Permissions model={model} />
      ) : (
        <Members key={role.id} model={model} role={role} />
      )}
    </section>
  );
}
