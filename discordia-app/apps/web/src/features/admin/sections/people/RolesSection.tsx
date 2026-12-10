import {
  useCreateRole,
  useRoleCatalog,
  useRoleDeletionPresentation,
  useRoleOrderAuthority,
  useRoleOrdering,
  useRolePermissionEditor,
  type MemberRolesAdapter,
  type RoleMembersAdapter,
  type RolesAdapter,
} from '@discordia/shared';
import { useEffect, type FormEvent } from 'react';

import { useServices } from '../../../../app/SignedIn';
import { Button, Field } from '../../../../design/primitives';
import type { AdminSectionProps } from '../../ServerSettings';
import {
  DefaultRolePicker,
  DeleteRoleDialog,
  OrderDialog,
} from './RoleDialogs';
import { RoleDetail } from './RoleDetail';
import { RoleList } from './RoleList';
import './people.css';

export type RolesGateway = RolesAdapter &
  RoleMembersAdapter &
  MemberRolesAdapter;

/**
 * Every shared owner the roles screen needs, wired once. The catalog is the
 * single source of rows; creation, deletion, permission editing and ordering
 * each keep their own confirmed state and ask the catalog to re-read after a
 * write instead of patching the list locally.
 */
export function useRolesModel(serverId: string, adapter: RolesGateway) {
  const { servers } = useServices();
  const catalog = useRoleCatalog(serverId, adapter);
  const creation = useCreateRole(serverId, adapter, () => catalog.refresh());
  const deletion = useRoleDeletionPresentation(
    serverId,
    adapter,
    catalog,
    creation,
  );
  const roles = deletion.roles;
  const editor = useRolePermissionEditor({
    adapter,
    catalog,
    roles,
    creationBusy: creation.busy,
  });
  const authority = useRoleOrderAuthority({
    serverId,
    roles,
    catalogComplete: catalog.complete,
    catalogAccessVersion: catalog.accessVersion,
    membership: servers.membership,
    assignments: adapter,
  });
  const ordering = useRoleOrdering({
    serverId,
    adapter,
    roles,
    catalogComplete: catalog.complete,
    accessVersion: catalog.accessVersion,
    authority: authority.authority,
    refreshCatalog: catalog.refresh,
    refreshAuthority: authority.refresh,
  });
  return {
    serverId,
    adapter,
    catalog,
    deletion,
    roles,
    editor,
    ordering,
    authority,
  };
}

export type RolesModel = ReturnType<typeof useRolesModel>;

/** Name field for a new role; an unconfirmed creation must be acknowledged. */
function CreateRoleForm({ model }: { model: RolesModel }) {
  const creation = model.deletion.creation;
  // A confirmed creation keeps the shared form locked until it is reset, so
  // the next role can only be typed after releasing it here.
  const { created, reset } = creation;
  useEffect(() => {
    if (created) reset();
  }, [created, reset]);
  function submit(event: FormEvent) {
    event.preventDefault();
    void creation.submit();
  }
  return (
    <form className="admin-toolbar" onSubmit={submit} noValidate>
      <Field
        label="Nuevo rol"
        value={creation.name}
        onChange={(event) => creation.setName(event.target.value)}
        error={creation.nameError}
        maxLength={100}
      />
      <Button type="submit" busy={creation.busy}>
        Crear rol
      </Button>
      {creation.uncertain ? (
        <label className="people-check">
          <input
            type="checkbox"
            checked={creation.acknowledged}
            onChange={(event) => creation.setAcknowledged(event.target.checked)}
          />
          Entiendo que el rol puede haberse creado igual
        </label>
      ) : null}
      {creation.error ? (
        <p className="admin-error" role="alert">
          {creation.error.message}
        </p>
      ) : null}
    </form>
  );
}

/**
 * Roles: the hierarchy on the left (strongest first, base role fixed) and the
 * selected role's permissions and members on the right.
 */
export function RolesSection({ server, admin }: AdminSectionProps) {
  const model = useRolesModel(server.id, admin.roles);
  const { catalog, deletion, ordering, authority } = model;
  const readOnly =
    authority.authority.ready && !authority.authority.canManageRoles;
  const access = deletion.accessError ?? model.editor.accessError;
  if (access) {
    return (
      <p className="admin-error" role="alert">
        {access.message}
      </p>
    );
  }
  return (
    <div className="admin-stack people-wide">
      {readOnly ? (
        <p className="admin-hint" role="status">
          No tenés permiso para gestionar los roles de este servidor.
        </p>
      ) : (
        <CreateRoleForm model={model} />
      )}
      <DefaultRolePicker model={model} />
      {catalog.error ? (
        <p className="admin-error" role="alert">
          {catalog.error.message}{' '}
          <button
            type="button"
            className="auth__link"
            onClick={() => void catalog.refresh()}
          >
            Reintentar
          </button>
        </p>
      ) : null}
      {deletion.deletionStatus || ordering.status ? (
        <p className="admin-hint" role="status">
          {deletion.deletionStatus ?? ordering.status}
        </p>
      ) : null}
      <div className="people-split">
        <RoleList model={model} />
        <RoleDetail model={model} />
      </div>
      <DeleteRoleDialog model={model} />
      <OrderDialog model={model} />
    </div>
  );
}
