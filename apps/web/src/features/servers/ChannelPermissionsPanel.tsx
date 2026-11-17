import { useRef, useState, useSyncExternalStore } from 'react';
import {
  getActiveSession,
  subscribeToSession,
  useActionToastResult,
  useChannelRoleOverrides,
  useRoleCatalog,
  type ChannelOverridePermission,
  type ChannelPermissionChoice,
  type ChannelRoleOverridesAdapter,
  type RolesAdapter,
  type ServerChannel,
  type ServerDetail,
} from '@discordia/shared';
import { ActionToast } from '../../components/ui/ActionToast';
import './channel-permissions.css';

type Props = {
  server: ServerDetail;
  adapter: ChannelRoleOverridesAdapter;
  rolesAdapter: RolesAdapter;
  refresh: () => void | Promise<void>;
  stale?: boolean;
};
type Editor = ReturnType<typeof useChannelRoleOverrides>;
type Catalog = ReturnType<typeof useRoleCatalog>;
const loginKey = () => {
  const identity = getActiveSession()?.identity;
  return identity ? `${identity.userId}/${identity.sessionId}` : '';
};
const labels: Record<ChannelOverridePermission, string> = {
  view_channels: 'Ver canal',
  send_messages: 'Enviar mensajes',
  manage_messages: 'Administrar mensajes',
  add_reactions: 'Reaccionar a mensajes',
  connect_voice: 'Conectarse a voz',
  speak: 'Hablar',
};
const choices: readonly [ChannelPermissionChoice, string][] = [
  ['inherit', 'Heredar'],
  ['allow', 'Permitir'],
  ['deny', 'Denegar'],
];

/** A positive navigation hint offers the editor; Servers still authorizes every
 * read and save. Losing the hint retires protected state. A logical login change
 * resets selection too, while token renewal and hidden administration preserve it.
 */
export function ChannelPermissionsPanel(props: Props) {
  const identity = useSyncExternalStore(subscribeToSession, loginKey, loginKey);
  if (!identity || props.server.canManageChannelPermissions !== true)
    return null;
  return (
    <ChannelPermissionsWorkspace
      key={`${props.server.id}/${identity}`}
      {...props}
    />
  );
}

/** Platform selection lives beside the retained editor; Shared owns the draft,
 * authorization failures and recovery. A catalog denial removes its role scope.
 */
function useChannelPermissionsSelection(props: Props) {
  const catalog = useRoleCatalog(props.server.id, props.rolesAdapter);
  const [channelId, selectChannel] = useState('');
  const [roleId, selectRole] = useState('');
  const channel = props.server.channels.find((item) => item.id === channelId);
  const role = catalog.roles.find((item) => item.id === roleId);
  const denied = ['forbidden', 'session_expired', 'unavailable'].includes(
    catalog.error?.code ?? '',
  );
  const editor = useChannelRoleOverrides({
    serverId: props.server.id,
    channelId: channel?.id ?? null,
    roleId: denied ? null : (role?.id ?? null),
    adapter: props.adapter,
    onSaved: props.refresh,
  });
  useActionToastResult(editor.saved, 'Permisos del canal guardados.');
  const blocked = editor.loading || editor.saving || props.stale === true;
  const selectionBlocked = blocked || editor.dirty || editor.requiresReload;
  return {
    catalog,
    channelId,
    roleId,
    channel,
    role,
    denied,
    editor,
    blocked,
    selectionBlocked,
    selectChannel,
    selectRole,
  };
}

function ChannelPermissionsWorkspace(props: Props) {
  const selection = useChannelPermissionsSelection(props);
  return (
    <section className="channel-permissions" aria-label="Permisos por canal">
      <h3>Permisos por canal</h3>
      <p>
        Estas excepciones cambian solo este canal. Los permisos generales del
        rol quedan iguales.
      </p>
      <ChannelPicker
        channels={props.server.channels}
        value={selection.channelId}
        disabled={selection.selectionBlocked}
        select={selection.selectChannel}
      />
      <RolePicker
        catalog={selection.catalog}
        value={selection.roleId}
        disabled={selection.selectionBlocked}
        select={selection.selectRole}
      />
      {selection.editor.dirty && (
        <p>Descartá o guardá el borrador antes de elegir otro canal o rol.</p>
      )}
      {props.stale && (
        <p role="status">Actualizá el servidor antes de editar permisos.</p>
      )}
      <EditorFeedback editor={selection.editor} blocked={selection.blocked} />
      {!selection.denied &&
        selection.channel &&
        selection.role &&
        selection.editor.baseline && (
          <ChannelPermissionForm
            key={`${selection.channel.id}/${selection.role.id}`}
            editor={selection.editor}
            channel={selection.channel}
            roleName={selection.role.name}
            blocked={selection.blocked}
          />
        )}
    </section>
  );
}

function ChannelPicker({
  channels,
  value,
  disabled,
  select,
}: {
  channels: readonly ServerChannel[];
  value: string;
  disabled: boolean;
  select: (id: string) => void;
}) {
  return (
    <label>
      Canal
      <select
        value={value}
        disabled={disabled}
        onChange={(event) => select(event.currentTarget.value)}
      >
        <option value="">Elegí un canal</option>
        {channels.map((channel) => (
          <option key={channel.id} value={channel.id}>
            {channel.name} ({channel.kind === 'text' ? 'texto' : 'voz'}) ·{' '}
            {channel.id}
          </option>
        ))}
      </select>
      {!channels.length && (
        <span>No hay canales visibles para seleccionar.</span>
      )}
    </label>
  );
}

function RolePicker({
  catalog,
  value,
  disabled,
  select,
}: {
  catalog: Catalog;
  value: string;
  disabled: boolean;
  select: (id: string) => void;
}) {
  const busy = disabled || catalog.loading || catalog.loadingMore;
  return (
    <div>
      <label>
        Rol
        <select
          value={value}
          disabled={busy || Boolean(catalog.error)}
          onChange={(event) => select(event.currentTarget.value)}
        >
          <option value="">Elegí un rol</option>
          {catalog.roles.map((role) => (
            <option key={role.id} value={role.id}>
              {role.name} · posición {role.hierarchyPosition} · {role.id}
            </option>
          ))}
        </select>
      </label>
      {catalog.loading && <p role="status">Cargando roles…</p>}
      {catalog.error && <ActionToast message={catalog.error.message} />}
      {catalog.loaded && !catalog.roles.length && (
        <p>No hay roles en las páginas cargadas.</p>
      )}
      <CatalogActions catalog={catalog} busy={busy} />
    </div>
  );
}

function CatalogActions({
  catalog,
  busy,
}: {
  catalog: Catalog;
  busy: boolean;
}) {
  return (
    <div className="server-form-actions">
      {catalog.error && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void catalog.refresh()}
        >
          Reintentar catálogo de roles
        </button>
      )}
      {catalog.nextCursor && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void catalog.loadMore()}
        >
          Cargar más roles
        </button>
      )}
    </div>
  );
}

/** Recovery is a read plus explicit adoption, never an automatic second PUT.
 * Show the newly read choices before replacing a draft; discarding local changes
 * alone cannot establish whether an earlier remote write committed.
 */
function EditorFeedback({
  editor,
  blocked,
}: {
  editor: Editor;
  blocked: boolean;
}) {
  return (
    <>
      {editor.loading && <p role="status">Leyendo permisos del canal…</p>}
      {editor.saving && <p role="status">Guardando permisos del canal…</p>}
      {editor.error && <ActionToast message={editor.error.message} />}
      {editor.refreshError && (
        <ActionToast message="Los permisos se guardaron, pero no pudimos actualizar la navegación. Actualizá el servidor." />
      )}
      {editor.requiresReload && (
        <p role="status">
          El guardado necesita revisión. Leé los permisos actuales y revisalos
          antes de volver a guardar.
        </p>
      )}
      {editor.reloaded && (
        <section aria-label="Permisos actuales para revisar">
          <h4>Lectura actual</h4>
          <p>
            Permitir:{' '}
            {editor.reloaded.allow.map((key) => labels[key]).join(', ') ||
              'ninguno'}
            . Denegar:{' '}
            {editor.reloaded.deny.map((key) => labels[key]).join(', ') ||
              'ninguno'}
            . Los demás se heredan.
          </p>
          <button type="button" disabled={blocked} onClick={editor.useReloaded}>
            Usar esta lectura y reemplazar el borrador
          </button>
        </section>
      )}
      {(editor.baseline || editor.error) && (
        <button
          type="button"
          disabled={blocked}
          onClick={() => void editor.reload()}
        >
          Leer permisos actuales
        </button>
      )}
    </>
  );
}

function ChannelPermissionChoices({
  editor,
  channel,
  blocked,
}: {
  editor: Editor;
  channel: ServerChannel;
  blocked: boolean;
}) {
  const permissions: ChannelOverridePermission[] =
    channel.kind === 'text'
      ? ['view_channels', 'send_messages', 'manage_messages', 'add_reactions']
      : ['view_channels', 'connect_voice', 'speak'];
  return (
    <div className="channel-permissions__choices">
      <p>
        Heredar usa la regla general; Permitir agrega acceso aquí; Denegar lo
        quita aquí y prevalece entre roles. Propietario y administradores
        conservan su acceso.
      </p>
      {permissions.map((permission) => (
        <fieldset key={permission} disabled={blocked}>
          <legend>{labels[permission]}</legend>
          {choices.map(([value, label]) => (
            <label key={value}>
              <input
                type="radio"
                name={`${channel.id}/${permission}`}
                value={value}
                checked={editor.choices[permission] === value}
                onChange={() => editor.setPermission(permission, value)}
              />
              {label}
            </label>
          ))}
        </fieldset>
      ))}
    </div>
  );
}

/** Confirmation belongs to the displayed draft. Any edit or baseline change
 * invalidates it, so confirmation cannot silently target a different replacement.
 * The Shared owner, mounted outside hidden presentation, owns all save semantics.
 */
type FormProps = {
  editor: Editor;
  channel: ServerChannel;
  roleName: string;
  blocked: boolean;
};
function ChannelPermissionForm(props: FormProps) {
  const { editor, channel, roleName, blocked } = props;
  const [confirmation, confirm] = useState<string>();
  const reviewButton = useRef<HTMLButtonElement>(null);
  const draftKey = JSON.stringify([editor.baseline?.version, editor.choices]);
  const reviewing = confirmation === draftKey && editor.canSave;
  const locked = blocked || editor.requiresReload || editor.accessDenied;
  const cancel = () => {
    confirm(undefined);
    reviewButton.current?.focus();
  };
  return (
    <div>
      <ChannelPermissionChoices
        editor={editor}
        channel={channel}
        blocked={locked || reviewing}
      />
      <DraftActions
        editor={editor}
        blocked={blocked}
        locked={locked || reviewing}
        discard={() => {
          cancel();
          editor.discardChanges();
        }}
      />
      <button
        ref={reviewButton}
        type="button"
        disabled={blocked || !editor.canSave}
        onClick={() => confirm(draftKey)}
      >
        Revisar y guardar
      </button>
      {reviewing && (
        <SaveConfirmation
          channel={channel}
          roleName={roleName}
          blocked={blocked}
          cancel={cancel}
          save={() => {
            confirm(undefined);
            void editor.save();
          }}
        />
      )}
    </div>
  );
}

function DraftActions({
  editor,
  blocked,
  locked,
  discard,
}: {
  editor: Editor;
  blocked: boolean;
  locked: boolean;
  discard: () => void;
}) {
  return (
    <div className="server-form-actions">
      <button
        type="button"
        disabled={blocked || !editor.dirty}
        onClick={discard}
      >
        Descartar borrador
      </button>
      <button type="button" disabled={locked} onClick={editor.inheritAll}>
        Heredar todos los permisos
      </button>
    </div>
  );
}

function SaveConfirmation({
  channel,
  roleName,
  blocked,
  cancel,
  save,
}: {
  channel: ServerChannel;
  roleName: string;
  blocked: boolean;
  cancel: () => void;
  save: () => void;
}) {
  return (
    <section aria-label="Confirmar permisos del canal">
      <p>
        ¿Guardar estas excepciones para {roleName} en {channel.name}? Los demás
        canales no cambian.
      </p>
      <button
        className="servers-primary"
        type="button"
        disabled={blocked}
        onClick={save}
      >
        Confirmar cambios
      </button>
      <button type="button" disabled={blocked} onClick={cancel}>
        Cancelar guardado
      </button>
    </section>
  );
}
