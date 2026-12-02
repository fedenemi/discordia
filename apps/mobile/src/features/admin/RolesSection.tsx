import {
  roleDropReference,
  roleOrderReasonMessage,
  useCreateRole,
  useDefaultRole,
  useRoleCatalog,
  useRoleDeletionPresentation,
  useRoleOrderAuthority,
  useRoleOrdering,
  useRolePermissionEditor,
  type ServerRole,
} from '@discordia/shared';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { Button, Field, LinkText, ToggleRow } from '../../design/primitives';
import { Sheet, SheetAction } from '../../design/Sheet';
import { useTheme } from '../../design/theme';
import { rolesAdapter, serversAdapter } from '../../platform/services';
import { Heading, Hint, Notice, Row, type AdminSectionProps } from './adminKit';
import { RoleDetail } from './RoleDetail';

/**
 * Every shared owner the roles screen needs, wired once. The catalog is the
 * single source of rows; creation, deletion, permission editing and ordering
 * keep their own confirmed state and ask the catalog to re-read after a write
 * instead of patching the list locally.
 */
function useRolesModel(serverId: string) {
  const adapter = rolesAdapter;
  const catalog = useRoleCatalog(serverId, adapter);
  const creation = useCreateRole(serverId, adapter, () => catalog.refresh());
  const deletion = useRoleDeletionPresentation(serverId, adapter, catalog, creation);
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
    membership: serversAdapter.membership,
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
  return { serverId, adapter, catalog, deletion, roles, editor, ordering, authority };
}

export type RolesModel = ReturnType<typeof useRolesModel>;

type Props = { model: RolesModel };

/** Name field for a new role; an unconfirmed creation must be acknowledged. */
function CreateRole({ model }: Props) {
  const creation = model.deletion.creation;
  // A confirmed creation keeps the shared form locked until it is reset, so
  // the next role can only be typed after releasing it here.
  const { created, reset } = creation;
  useEffect(() => {
    if (created) reset();
  }, [created, reset]);
  return (
    <>
      <Field
        label="Nuevo rol"
        value={creation.name}
        onChangeText={creation.setName}
        error={creation.nameError}
        maxLength={100}
        editable={!creation.busy}
        onSubmitEditing={() => void creation.submit()}
      />
      {creation.uncertain ? (
        <ToggleRow
          label="Crear de todos modos"
          detail="El rol puede haberse creado igual."
          value={creation.acknowledged}
          onChange={creation.setAcknowledged}
        />
      ) : null}
      <Notice text={creation.error?.message} />
      <Button
        label="Crear rol"
        busy={creation.busy}
        onPress={() => void creation.submit()}
      />
    </>
  );
}

/**
 * The role every new member receives. The shared owner reads the current
 * default itself; after a confirmed change the catalog is re-read so the list
 * shows the new marker.
 */
function DefaultRole({ model }: Props) {
  const choice = useDefaultRole(model.serverId, model.adapter);
  const { refresh } = model.catalog;
  const confirmed = choice.selectedDefault?.id;
  const seen = useRef(confirmed);
  useEffect(() => {
    if (confirmed && confirmed !== seen.current) void refresh();
    seen.current = confirmed;
  }, [confirmed, refresh]);
  const current = choice.selectedRoleId ?? choice.defaultRole?.id;
  return (
    <>
      <Heading text="Rol predeterminado" />
      <Hint text="Lo reciben quienes entran al servidor." />
      {choice.roles.map(role => (
        <ToggleRow
          key={role.id}
          label={role.name}
          value={role.id === current}
          disabled={choice.busy || !choice.loaded}
          onChange={() => choice.setSelectedRoleId(role.id)}
        />
      ))}
      <Notice
        text={
          choice.selectionError ?? choice.error?.message ?? choice.catalogError?.message
        }
      />
      <Button
        variant="ghost"
        label="Guardar predeterminado"
        busy={choice.busy}
        disabled={!choice.selectedRoleId}
        onPress={() => void choice.submit()}
      />
    </>
  );
}

/** Typed-name confirmation for deleting a role; it cannot be undone. */
function DeleteRole({ model }: Props) {
  const { deletion } = model;
  const intent = deletion.intent;
  const state = deletion.deletion;
  if (!intent) return null;
  return (
    <>
      <Heading text={`Eliminar ${intent.name}`} />
      <Hint text="Quienes tengan este rol pierden sus permisos. No se puede deshacer." />
      <Field
        label={`Escribí ${intent.name} para confirmar`}
        value={deletion.confirmation}
        onChangeText={deletion.edit}
        autoCapitalize="none"
        autoCorrect={false}
      />
      {state.uncertain ? (
        <ToggleRow
          label="Eliminar de todos modos"
          detail="El rol puede haberse eliminado igual."
          value={state.acknowledged}
          onChange={deletion.acknowledge}
        />
      ) : null}
      <Notice text={state.error?.message ?? state.refreshError?.message} />
      <Button
        variant="danger"
        label="Eliminar rol"
        busy={state.busy}
        disabled={deletion.confirmation !== intent.name}
        onPress={deletion.confirm}
      />
      <Button variant="ghost" label="Cancelar" onPress={deletion.cancel} />
    </>
  );
}

/** Confirmation of one proposed move in the hierarchy. */
function OrderIntent({ model }: Props) {
  const { ordering } = model;
  const intent = ordering.intent;
  if (!intent) return null;
  return (
    <>
      <Heading text="Cambiar la jerarquía" />
      <Hint
        text={`Vas a mover ${intent.roleName} ${intent.destinationLabel}. La jerarquía decide a quién puede administrar cada rol.`}
      />
      <Notice text={ordering.error?.message} />
      <Button
        label="Mover rol"
        busy={ordering.busy}
        onPress={() => void ordering.confirm()}
      />
      <Button variant="ghost" label="Cancelar" onPress={ordering.cancel} />
    </>
  );
}

type MoveProps = Props & { roleId: string | undefined; onClose: () => void };

/**
 * Where a role can go, as a sheet: the touch counterpart of dragging it onto
 * another row on desktop. Choosing a role puts the moved one in its place, any
 * number of positions away, as one proposal the user still has to confirm.
 * Only destinations the shared rule allows are listed.
 */
function MoveSheet({ model, roleId, onClose }: MoveProps) {
  const { ordering, roles } = model;
  const moving = roles.find(role => role.id === roleId);
  const destinations = moving
    ? roles.flatMap(target => {
        const reference = roleDropReference(roles, moving.id, target.id);
        if (reference === undefined) return [];
        const proposal = ordering.moveAvailability(moving.id, reference).proposal;
        return proposal ? [{ target, reference, proposal }] : [];
      })
    : [];
  return (
    <Sheet
      open={moving !== undefined}
      title={`Mover ${moving?.name ?? ''}`}
      onClose={onClose}>
      {destinations.map(({ target, reference, proposal }) => (
        <SheetAction
          key={target.id}
          icon={proposal.direction === 'up' ? 'arrowUp' : 'arrowDown'}
          label={`Mover ${proposal.destinationLabel}`}
          onPress={() => {
            ordering.requestMove(proposal.roleId, reference);
            onClose();
          }}
        />
      ))}
    </Sheet>
  );
}

type RowProps = Props & {
  role: ServerRole;
  index: number;
  onMove: (roleId: string) => void;
};

/** One role with its move and deletion actions; tapping it opens the detail. */
function RoleRow({ role, index, model, onMove }: RowProps) {
  const { spacing } = useTheme();
  const { editor, deletion, ordering, authority } = model;
  const readOnly = authority.authority.ready && !authority.authority.canManageRoles;
  const up = ordering.availability(role.id, 'up');
  const down = ordering.availability(role.id, 'down');
  const blocked = ordering.pending || editor.rowActionsDisabled;
  const selected = editor.selected?.id === role.id;
  const fixed = roleOrderReasonMessage(up.reason);
  return (
    <View style={{ gap: spacing.sm }}>
      <Row
        index={index}
        title={role.isDefault ? `${role.name} · predeterminado` : role.name}
        detail={selected ? fixed : undefined}
        onPress={() => editor.select(role)}>
        {!blocked && (up.proposal || down.proposal) ? (
          <LinkText label="Mover" onPress={() => onMove(role.id)} />
        ) : null}
        {readOnly || role.isDefault || editor.rowActionsDisabled ? null : (
          <LinkText label="Eliminar" onPress={() => deletion.select(role)} />
        )}
      </Row>
      {selected ? <RoleDetail model={model} role={role} /> : null}
    </View>
  );
}

/** The hierarchy, strongest first; the base role stays fixed at the bottom. */
function RoleList({ model }: Props) {
  const { catalog, roles } = model;
  const [movingId, setMovingId] = useState<string>();
  if (!catalog.loaded && catalog.loading) return <Hint text="Cargando roles…" />;
  return (
    <>
      {roles.map((role, index) => (
        <RoleRow
          key={role.id}
          role={role}
          index={index}
          model={model}
          onMove={setMovingId}
        />
      ))}
      <MoveSheet model={model} roleId={movingId} onClose={() => setMovingId(undefined)} />
      {catalog.hasMore ? (
        <Button
          variant="ghost"
          label="Cargar más roles"
          busy={catalog.loadingMore}
          onPress={() => model.editor.loadMore()}
        />
      ) : null}
      {catalog.complete ? null : (
        <Hint text="Cargá todos los roles para poder ordenarlos." />
      )}
    </>
  );
}

/**
 * Roles in hierarchy order. A move or a deletion is first prepared as an
 * intent shown above the list and only sent after the user confirms it; the
 * selected role expands in place with its permissions and members.
 */
export function RolesSection({ detail }: AdminSectionProps) {
  const model = useRolesModel(detail.id);
  const { catalog, deletion, ordering, authority } = model;
  const readOnly = authority.authority.ready && !authority.authority.canManageRoles;
  const access = deletion.accessError ?? model.editor.accessError;
  if (access) return <Notice text={access.message} />;
  const status = deletion.deletionStatus ?? ordering.status;
  return (
    <>
      {readOnly ? (
        <Hint text="No tenés permiso para gestionar los roles de este servidor." />
      ) : null}
      <DeleteRole model={model} />
      <OrderIntent model={model} />
      {status ? <Hint text={status} /> : null}
      <Heading text="Jerarquía" />
      <Notice text={catalog.error?.message} onRetry={() => void catalog.refresh()} />
      <RoleList model={model} />
      {readOnly ? null : <CreateRole model={model} />}
      <DefaultRole model={model} />
    </>
  );
}
