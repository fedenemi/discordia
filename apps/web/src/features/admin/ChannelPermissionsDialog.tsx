import {
  CHANNEL_OVERRIDE_PERMISSIONS,
  useChannelRoleOverrides,
  useRoleCatalog,
  type ServerChannel,
} from '@discordia/shared';
import { useState } from 'react';

import { Modal } from '../../design/overlays';
import { Button, Segmented, Skeleton } from '../../design/primitives';
import { DialogActions, DialogError } from '../servers/ServerDialogs';
import type { AdminSectionProps } from './ServerSettings';
import { CHOICE_OPTIONS, OVERRIDE_LABELS } from './sections/people/labels';
import './sections/people/people.css';

export type ChannelPermissionsProps = AdminSectionProps & {
  channel: ServerChannel;
};

type EditorProps = ChannelPermissionsProps & { roleId: string };

type Overrides = ReturnType<typeof useChannelRoleOverrides>;

function OverrideRows({ editor }: { editor: Overrides }) {
  return (
    <ul className="admin-list" aria-label="Permisos en este canal">
      {CHANNEL_OVERRIDE_PERMISSIONS.map((permission) => (
        <li key={permission} className="admin-row people-override">
          <span className="admin-row__grow">{OVERRIDE_LABELS[permission]}</span>
          <Segmented
            label={OVERRIDE_LABELS[permission]}
            value={editor.choices[permission]}
            options={CHOICE_OPTIONS}
            onChange={(choice) => editor.setPermission(permission, choice)}
          />
        </li>
      ))}
    </ul>
  );
}

/** Shown once a save was refused or unconfirmed: re-read, then decide. */
function ReloadBar({ editor }: { editor: Overrides }) {
  if (!editor.requiresReload) return null;
  return (
    <div className="admin-toolbar" role="status">
      <Button variant="ghost" onClick={() => void editor.reload()}>
        Leer permisos actuales
      </Button>
      <Button
        variant="ghost"
        disabled={!editor.reloaded}
        onClick={editor.useReloaded}
      >
        Usar la versión guardada
      </Button>
    </div>
  );
}

/**
 * Overrides of one role in one channel. Each permission inherits the role's
 * server-wide grant, or is allowed or denied just here. A conflict or an
 * unconfirmed save keeps the draft but blocks saving until the current state
 * has been re-read and reviewed.
 */
function OverrideEditor({
  server,
  channel,
  admin,
  roleId,
  onClose,
}: EditorProps) {
  const editor = useChannelRoleOverrides({
    serverId: server.id,
    channelId: channel.id,
    roleId,
    adapter: admin.overrides,
  });
  if (editor.accessDenied) {
    return <DialogError message={editor.error?.message} />;
  }
  if (editor.loading && !editor.baseline) return <Skeleton width="60%" />;
  return (
    <>
      <OverrideRows editor={editor} />
      <DialogError
        message={editor.error?.message ?? editor.refreshError?.message}
      />
      <ReloadBar editor={editor} />
      <DialogActions onClose={onClose}>
        <Button
          variant="ghost"
          disabled={!editor.dirty || editor.saving}
          onClick={editor.inheritAll}
        >
          Heredar todo
        </Button>
        <Button
          busy={editor.saving}
          disabled={!editor.canSave}
          onClick={() => void editor.save()}
        >
          Guardar
        </Button>
      </DialogActions>
    </>
  );
}

/** Per-role permission overrides for one channel. */
export function ChannelPermissionsDialog(props: ChannelPermissionsProps) {
  const { channel, server, admin, onClose } = props;
  const catalog = useRoleCatalog(server.id, admin.roles);
  const [chosen, setChosen] = useState<string>();
  const roleId = chosen ?? catalog.roles[0]?.id;
  return (
    <Modal title={`Permisos de #${channel.name}`} onClose={onClose}>
      {catalog.error ? <DialogError message={catalog.error.message} /> : null}
      <label className="ui-field">
        <span>Rol</span>
        <select
          className="people-select"
          value={roleId ?? ''}
          disabled={!catalog.loaded}
          onChange={(event) => setChosen(event.target.value)}
        >
          {catalog.roles.map((role) => (
            <option key={role.id} value={role.id}>
              {role.name}
            </option>
          ))}
        </select>
      </label>
      {catalog.hasMore ? (
        <Button variant="ghost" onClick={() => void catalog.loadMore()}>
          Cargar más roles
        </Button>
      ) : null}
      {roleId ? (
        // Keyed by role: each role has its own editor, draft and revision.
        <OverrideEditor key={roleId} {...props} roleId={roleId} />
      ) : (
        <Skeleton width="60%" />
      )}
    </Modal>
  );
}
