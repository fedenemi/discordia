import { useNotificationMutes, type NotificationMode } from '@discordia/shared';

import { SheetAction } from '../../design/Sheet';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { FormError } from '../auth/LoginView';

const MODES: readonly { mode: NotificationMode; label: string }[] = [
  { mode: 'all', label: 'Todos los mensajes' },
  { mode: 'mentions', label: 'Solo menciones' },
  { mode: 'none', label: 'Nada' },
];

type NotificationSettingsProps = {
  serverId: string;
  /** Omit to edit the whole server; set to edit one channel's override. */
  channelId?: string;
};

/**
 * Mute and notification mode for a server or for one channel. A channel may
 * follow the server ("Igual que el servidor") or override it. The shared hook
 * admits one write at a time and reads the result back from the live unread
 * session, so the checkmarks always show what the server stored.
 */
export function NotificationSettings({ serverId, channelId }: NotificationSettingsProps) {
  const { colors } = useTheme();
  const mutes = useNotificationMutes(serverId);
  const alert = mutes.alertState;
  if (!alert || !mutes.available) {
    return (
      <Text style={{ color: colors.textMuted }}>
        Las notificaciones de este servidor no están disponibles por el momento.
      </Text>
    );
  }
  const muted = channelId ? alert.mutedChannelIds.includes(channelId) : alert.serverMuted;
  const override = channelId ? alert.preferences?.channels[channelId] : undefined;
  const current = channelId ? override : alert.preferences?.server;
  return (
    <>
      <SheetAction
        icon={muted ? 'bell' : 'bellOff'}
        label={muted ? 'Dejar de silenciar' : 'Silenciar'}
        disabled={mutes.pending}
        onPress={() => void mutes.setMuted(channelId, !muted)}
      />
      {mutes.preferencesAvailable ? (
        <>
          {channelId ? (
            <SheetAction
              label="Igual que el servidor"
              selected={override === undefined}
              disabled={mutes.pending}
              onPress={() => void mutes.setPreference(channelId, null)}
            />
          ) : null}
          {MODES.map(({ mode, label }) => (
            <SheetAction
              key={mode}
              label={label}
              selected={current === mode}
              disabled={mutes.pending}
              onPress={() => void mutes.setPreference(channelId, mode)}
            />
          ))}
        </>
      ) : null}
      <FormError message={mutes.error} />
    </>
  );
}
