import {
  useActionToasts,
  useAuthSession,
  useChannelRoleOverrides,
  useRoleCatalog,
  type ChannelOverrideChoices,
  type ChannelOverridePermission,
  type ChannelPermissionChoice,
  type ChannelRoleOverridesAdapter,
  type RolesAdapter,
  type ServerDetail,
} from '@discordia/shared';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { ActionToast } from '../../components/ui/ActionToast';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { Sheet } from '../../components/ui/Sheet';
import { theme } from '../../components/ui/theme';
import {
  mobileChannelRoleOverridesAdapter,
  mobileRolesAdapter,
} from '../../core/mobileRolesAdapter';
import { admin, AdminSearchSelect } from './AdministrationUI';
import { ServerButton } from './ServerControls';

type Props = {
  server: ServerDetail;
  stale: boolean;
  refresh: () => void | Promise<void>;
  adapter?: ChannelRoleOverridesAdapter;
  rolesAdapter?: RolesAdapter;
};
type OwnerProps = Props & {
  adapter: ChannelRoleOverridesAdapter;
  rolesAdapter: RolesAdapter;
};
type Model = ReturnType<typeof usePermissionEditor>;
const labels: Record<ChannelOverridePermission, string> = {
  view_channels: 'Ver canal',
  send_messages: 'Enviar mensajes',
  manage_messages: 'Administrar mensajes',
  add_reactions: 'Añadir reacciones',
  connect_voice: 'Conectarse a voz',
  speak: 'Hablar',
};
const textPermissions: ChannelOverridePermission[] = [
  'view_channels',
  'send_messages',
  'manage_messages',
  'add_reactions',
];
const voicePermissions: ChannelOverridePermission[] = [
  'view_channels',
  'connect_voice',
  'speak',
];
const choices: [ChannelPermissionChoice, string][] = [
  ['inherit', 'Heredar'],
  ['allow', 'Permitir'],
  ['deny', 'Denegar'],
];

/** Navigation offers entry, never authority. A new logical login retires the
 * entire native workspace; rotating that login's token preserves its draft.
 * Servers still authorizes catalog reads and each scoped override operation.
 */
export function ChannelPermissionsPanel(props: Props) {
  const { session } = useAuthSession();
  if (!props.server.canManageChannelPermissions || !session) return null;
  const key = `${props.server.id}:${session.identity.userId}:${session.identity.sessionId}`;
  return (
    <PermissionsEntry
      key={key}
      {...props}
      adapter={props.adapter ?? mobileChannelRoleOverridesAdapter}
      rolesAdapter={props.rolesAdapter ?? mobileRolesAdapter}
    />
  );
}

/** Mount lazily, then retain the owner outside Sheet. Native modal dismissal
 * unmounts its controls, so putting Shared's hook inside would erase recovery.
 */
function PermissionsEntry(props: OwnerProps) {
  const [opened, setOpened] = useState(false);
  const [visited, setVisited] = useState(false);
  return (
    <View style={admin.workspace}>
      <ServerButton
        title="Permisos por canal"
        disabled={props.stale || !props.server.channels.length}
        onPress={() => {
          setVisited(true);
          setOpened(true);
        }}
      />
      {visited && (
        <PermissionWorkspace {...props} opened={opened} close={() => setOpened(false)} />
      )}
    </View>
  );
}

/** Shared owns writes, revisions and uncertainty. Native state owns selection
 * and consent only. Dirty/recovery selections stay fixed until explicit discard
 * or adoption, so choosing another target cannot silently lose pending work.
 */
function usePermissionEditor(props: OwnerProps) {
  const publish = useActionToasts()?.publish;
  const catalog = useRoleCatalog(props.server.id, props.rolesAdapter);
  const [channelId, setChannelId] = useState<string | null>(null);
  const [roleId, setRoleId] = useState<string | null>(null);
  const [review, setReview] = useState<ChannelOverrideChoices>();
  const channel = props.server.channels.find(item => item.id === channelId);
  const role = catalog.roles.find(item => item.id === roleId);
  const catalogDenied =
    !!catalog.error &&
    ['forbidden', 'session_expired', 'unavailable'].includes(catalog.error.code);
  const editor = useChannelRoleOverrides({
    serverId: props.server.id,
    channelId: !catalogDenied && channel ? channel.id : null,
    roleId: !catalogDenied && role ? role.id : null,
    adapter: props.adapter,
    onSaved: async () => {
      publish?.('Permisos del canal guardados correctamente.');
      await props.refresh();
    },
  });
  const busy = editor.loading || editor.saving;
  const locked = props.stale || busy;
  const selectionLocked = locked || editor.dirty || editor.requiresReload;
  const permissions = channel?.kind === 'voice' ? voicePermissions : textPermissions;
  const confirming = review === editor.choices && editor.canSave && !locked;
  return {
    catalog,
    catalogDenied,
    channel,
    role,
    editor,
    locked,
    selectionLocked,
    permissions,
    confirming,
    review: () => setReview(editor.choices),
    cancelReview: () => setReview(undefined),
    selectChannel: (id: string) => {
      if (!selectionLocked) {
        setChannelId(id);
        setRoleId(null);
      }
    },
    selectRole: (id: string) => {
      if (!selectionLocked) setRoleId(id);
    },
  };
}

function PermissionWorkspace(props: OwnerProps & { opened: boolean; close: () => void }) {
  const model = usePermissionEditor(props);
  return (
    <>
      <ActionToast
        message={model.editor.error?.message ?? model.catalog.error?.message}
      />
      <ActionToast message={model.editor.refreshError?.message} />
      {props.opened && (
        <Sheet
          title="Permisos por canal"
          close={props.close}
          locked={model.editor.saving}>
          {props.stale && (
            <Text style={admin.muted}>La navegación está desactualizada.</Text>
          )}
          <PermissionContent model={model} server={props.server} />
        </Sheet>
      )}
    </>
  );
}

function PermissionContent({ model, server }: { model: Model; server: ServerDetail }) {
  const { editor, catalog, catalogDenied } = model;
  if (catalogDenied || editor.accessDenied)
    return (
      <View style={admin.workspace}>
        <Text accessibilityRole="alert" style={admin.error}>
          {editor.error?.message ?? catalog.error?.message}
        </Text>
        <ServerButton
          title="Comprobar acceso"
          disabled={editor.loading || catalog.loading}
          onPress={() => {
            if (catalogDenied) catalog.refresh();
            else void editor.reload();
          }}
        />
      </View>
    );
  return (
    <View style={admin.workspace}>
      <Text style={admin.muted}>
        Heredar usa los permisos generales del rol. Permitir o denegar crea una excepción
        sólo en este canal. Una denegación prevalece entre roles; propietario y
        administrador conservan su acceso.
      </Text>
      <PermissionSelection model={model} server={server} />
      {editor.loading && (
        <Text accessibilityLiveRegion="polite" style={admin.muted}>
          Cargando permisos…
        </Text>
      )}
      {model.channel && model.role && editor.baseline && (
        <PermissionDraft model={model} />
      )}
      {model.channel && model.role && !editor.baseline && !editor.loading && (
        <ServerButton title="Cargar permisos" onPress={() => void editor.reload()} />
      )}
    </View>
  );
}

function PermissionSelection({ model, server }: { model: Model; server: ServerDetail }) {
  const { catalog, selectionLocked } = model;
  return (
    <View style={admin.workspace}>
      <Text style={admin.body}>Canal: {model.channel?.name ?? 'Sin seleccionar'}</Text>
      <AdminSearchSelect
        label="Buscar canal"
        disabled={selectionLocked}
        options={server.channels.map(item => ({ id: item.id, label: item.name }))}
        onSelect={model.selectChannel}
      />
      <Text style={admin.body}>Rol: {model.role?.name ?? 'Sin seleccionar'}</Text>
      <AdminSearchSelect
        label="Buscar rol en la lista cargada"
        disabled={selectionLocked || !model.channel || catalog.loading}
        options={catalog.roles.map(item => ({
          id: item.id,
          label: `${item.name} · ${item.id}`,
        }))}
        onSelect={model.selectRole}
      />
      <RoleCatalogControls model={model} />
      {(model.editor.dirty || model.editor.requiresReload) && (
        <Text style={admin.muted}>
          Descartá los cambios o revisá el resultado pendiente antes de cambiar canal o
          rol.
        </Text>
      )}
    </View>
  );
}

function RoleCatalogControls({ model: { catalog, selectionLocked } }: { model: Model }) {
  return (
    <View style={admin.workspace}>
      {catalog.loading && (
        <Text accessibilityLiveRegion="polite" style={admin.muted}>
          Cargando roles…
        </Text>
      )}
      {catalog.loaded && !catalog.roles.length && (
        <Text style={admin.muted}>No hay roles disponibles.</Text>
      )}
      <View style={admin.wrap}>
        {catalog.error && (
          <ServerButton
            title="Reintentar roles"
            disabled={selectionLocked || catalog.loading || catalog.loadingMore}
            onPress={catalog.refresh}
          />
        )}
        {!!catalog.nextCursor && (
          <ServerButton
            title="Cargar más roles"
            disabled={selectionLocked || catalog.loading || catalog.loadingMore}
            onPress={catalog.loadMore}
          />
        )}
      </View>
    </View>
  );
}

function PermissionDraft({ model }: { model: Model }) {
  const { editor } = model;
  return (
    <View style={admin.workspace}>
      {model.permissions.map(permission => (
        <PermissionChoice key={permission} permission={permission} model={model} />
      ))}
      <View style={admin.wrap}>
        <ServerButton
          title="Restablecer herencia"
          disabled={model.locked}
          onPress={editor.inheritAll}
        />
        <ServerButton
          title="Descartar cambios"
          disabled={model.locked || !editor.dirty}
          onPress={editor.discardChanges}
        />
      </View>
      <PermissionRecovery model={model} />
      {editor.saved && !editor.dirty && !editor.requiresReload && (
        <Text accessibilityLiveRegion="polite" style={admin.muted}>
          Permisos guardados en este canal.
        </Text>
      )}
      {model.confirming ? (
        <PermissionConfirmation model={model} />
      ) : (
        <ServerButton
          title={editor.saving ? 'Guardando permisos…' : 'Revisar cambios'}
          primary
          disabled={!editor.canSave || model.locked}
          onPress={model.review}
        />
      )}
    </View>
  );
}

function PermissionChoice({
  permission,
  model,
}: {
  permission: ChannelOverridePermission;
  model: Model;
}) {
  return (
    <View
      style={admin.divider}
      accessibilityRole="radiogroup"
      accessibilityLabel={labels[permission]}>
      <Text style={admin.body}>{labels[permission]}</Text>
      <View style={admin.wrap}>
        {choices.map(([choice, label]) => {
          const checked = model.editor.choices[permission] === choice;
          return (
            <Pressable
              key={choice}
              accessibilityRole="radio"
              accessibilityLabel={`${labels[permission]}: ${label}`}
              accessibilityState={{ checked, disabled: model.locked }}
              disabled={model.locked}
              onPress={() => model.editor.setPermission(permission, choice)}
              style={[
                admin.input,
                { minWidth: 80, justifyContent: 'center' },
                checked && {
                  borderColor: theme.colors.brand,
                  backgroundColor: theme.colors.brandSoft,
                },
              ]}>
              <Text style={admin.body}>
                {checked ? '● ' : '○ '}
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function PermissionRecovery({ model }: { model: Model }) {
  const { editor } = model;
  if (!editor.requiresReload) return null;
  return (
    <View style={admin.card}>
      <Text accessibilityRole="alert" style={admin.body}>
        El borrador sigue aquí. El resultado guardado puede ser distinto: cargalo y
        revisalo antes de volver a guardar. Cancelar no deshace un cambio confirmado en el
        servidor.
      </Text>
      <ServerButton
        title="Leer permisos guardados"
        disabled={model.locked}
        onPress={() => void editor.reload()}
      />
      {editor.reloaded && (
        <>
          <Text style={admin.body}>Permisos guardados actualmente:</Text>
          {model.permissions.map(permission => (
            <Text key={permission} style={admin.muted}>
              {labels[permission]}:{' '}
              {editor.reloaded!.deny.includes(permission)
                ? 'Denegar'
                : editor.reloaded!.allow.includes(permission)
                  ? 'Permitir'
                  : 'Heredar'}
            </Text>
          ))}
          <ServerButton
            title="Usar permisos guardados"
            disabled={model.locked}
            onPress={editor.useReloaded}
          />
        </>
      )}
    </View>
  );
}

/** Consent belongs to the exact current draft. Changing choices, resource,
 * baseline or login invalidates review rather than saving another configuration.
 */
function PermissionConfirmation({ model }: { model: Model }) {
  return (
    <View style={admin.card}>
      <Text accessibilityRole="header" style={admin.title}>
        Confirmar permisos
      </Text>
      <Text style={admin.body}>
        Canal: {model.channel?.name} · Rol: {model.role?.name}
      </Text>
      <Text style={admin.muted}>
        Sólo cambia este canal. Los permisos generales del rol y los demás canales siguen
        iguales.
      </Text>
      {model.permissions.map(permission => (
        <Text key={permission} style={admin.body}>
          {labels[permission]}:{' '}
          {choices.find(([value]) => value === model.editor.choices[permission])![1]}
        </Text>
      ))}
      <View style={admin.wrap}>
        <ServerButton title="Cancelar confirmación" onPress={model.cancelReview} />
        <ServerButton
          title="Confirmar permisos"
          primary
          disabled={!model.editor.canSave || model.locked}
          onPress={() => void model.editor.save()}
        />
      </View>
    </View>
  );
}
