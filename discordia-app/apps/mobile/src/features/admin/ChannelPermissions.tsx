import {
  CHANNEL_OVERRIDE_PERMISSIONS,
  useChannelRoleOverrides,
  useRoleCatalog,
  type ServerChannel,
} from '@discordia/shared';
import { useState } from 'react';
import { View } from 'react-native';

import { Button } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { channelOverridesAdapter, rolesAdapter } from '../../platform/services';
import { Choice, Heading, Hint, Notice, type AdminSectionProps } from './adminKit';
import { OVERRIDE_CHOICES, PERMISSION_LABELS } from './adminModel';

type Overrides = ReturnType<typeof useChannelRoleOverrides>;

/** Inherit, allow or deny for each permission a channel may override. */
function OverrideRows({ editor }: { editor: Overrides }) {
  const { colors, spacing } = useTheme();
  const locked = editor.saving || editor.loading;
  return (
    <>
      {CHANNEL_OVERRIDE_PERMISSIONS.map(permission => (
        <View key={permission} style={{ gap: spacing.xs }}>
          <Text style={{ color: colors.textStrong, fontWeight: '600' }}>
            {PERMISSION_LABELS[permission]}
          </Text>
          <Choice
            label={PERMISSION_LABELS[permission]}
            value={editor.choices[permission]}
            options={OVERRIDE_CHOICES}
            disabled={locked}
            onChange={choice => editor.setPermission(permission, choice)}
          />
        </View>
      ))}
    </>
  );
}

/** Shown once a save was refused or unconfirmed: re-read, then decide. */
function ReloadBar({ editor }: { editor: Overrides }) {
  if (!editor.requiresReload) return null;
  return (
    <>
      <Hint text="Los permisos cambiaron en el servidor. Actualizá antes de guardar." />
      <Button
        variant="ghost"
        label="Leer permisos actuales"
        onPress={() => void editor.reload()}
      />
      <Button
        variant="ghost"
        label="Usar la versión guardada"
        disabled={!editor.reloaded}
        onPress={editor.useReloaded}
      />
    </>
  );
}

type EditorProps = { serverId: string; channelId: string; roleId: string };

/**
 * Overrides of one role in one channel. A conflict or an unconfirmed save keeps
 * the draft but blocks saving until the current state was re-read and reviewed.
 */
function OverrideEditor({ serverId, channelId, roleId }: EditorProps) {
  const editor = useChannelRoleOverrides({
    serverId,
    channelId,
    roleId,
    adapter: channelOverridesAdapter,
  });
  if (editor.accessDenied) return <Notice text={editor.error?.message} />;
  if (editor.loading && !editor.baseline) return <Hint text="Cargando…" />;
  return (
    <>
      <OverrideRows editor={editor} />
      <Notice text={editor.error?.message ?? editor.refreshError?.message} />
      {editor.saved && !editor.dirty ? <Hint text="Permisos guardados." /> : null}
      <ReloadBar editor={editor} />
      <Button
        label="Guardar"
        busy={editor.saving}
        disabled={!editor.canSave}
        onPress={() => void editor.save()}
      />
      <Button
        variant="ghost"
        label="Heredar todo"
        disabled={editor.saving}
        onPress={editor.inheritAll}
      />
      <Button
        variant="ghost"
        label="Descartar cambios"
        disabled={!editor.dirty || editor.saving}
        onPress={editor.discardChanges}
      />
    </>
  );
}

export type ChannelPermissionsProps = AdminSectionProps & { channel: ServerChannel };

/**
 * Per-role permission overrides for one channel. The role is chosen first; each
 * role has its own editor, draft and revision, so the editor is keyed by role.
 */
export function ChannelPermissions({ detail, channel }: ChannelPermissionsProps) {
  const catalog = useRoleCatalog(detail.id, rolesAdapter);
  const [chosen, setChosen] = useState<string>();
  const roleId = chosen ?? catalog.roles[0]?.id;
  const options = catalog.roles.map(role => ({ value: role.id, label: role.name }));
  return (
    <>
      <Hint text="Cada permiso hereda lo que el rol tiene en el servidor, o se permite o se niega solo en este canal." />
      <Notice text={catalog.error?.message} onRetry={() => void catalog.refresh()} />
      <Heading text="Rol" />
      {roleId ? (
        <Choice label="Rol" value={roleId} options={options} onChange={setChosen} />
      ) : (
        <Hint text="Cargando roles…" />
      )}
      {catalog.hasMore ? (
        <Button
          variant="ghost"
          label="Cargar más roles"
          busy={catalog.loadingMore}
          onPress={() => void catalog.loadMore()}
        />
      ) : null}
      {roleId ? (
        <OverrideEditor
          key={roleId}
          serverId={detail.id}
          channelId={channel.id}
          roleId={roleId}
        />
      ) : null}
    </>
  );
}
