import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { Text, View } from 'react-native';
import {
  useVoicePresence,
  type ServerChannel,
  type VoicePresenceAdapter,
} from '@discordia/shared';
import { Icon } from '../../components/ui/Icon';
import { ServerButton } from './ServerControls';
import { VoicePresenceList } from './VoicePresenceList';
import { styles } from './styles';

export function MobileChannelEntry({
  disabled,
  channel,
  unread,
  hasMention = false,
  canManageChannels,
  managementDisabled,
  openChannel,
  edit,
  move,
  remove,
  presence,
  voicePresenceAdapter,
}: {
  disabled?: boolean;
  channel: ServerChannel;
  unread: boolean;
  hasMention?: boolean;
  canManageChannels: boolean;
  managementDisabled: boolean;
  openChannel: (channelId: string) => void;
  edit: () => void;
  move: () => void;
  remove: () => void;
  presence: ReturnType<typeof useVoicePresence>;
  voicePresenceAdapter?: VoicePresenceAdapter;
}) {
  const kind = channel.kind;
  const kindLabel = kind === 'text' ? 'texto' : 'voz';
  return (
    <View>
      <View style={styles.channelRow}>
        <Pressable
          accessibilityRole="button"
          disabled={disabled}
          accessibilityState={{ disabled }}
          accessibilityLabel={`Abrir canal ${channel.name}${
            kind === 'text' && hasMention
              ? ', menciones pendientes'
              : kind === 'text' && unread
                ? ', actividad sin leer'
                : ''
          }`}
          onPress={() => openChannel(channel.id)}
          style={({ pressed }) => [styles.channelButton, pressed && styles.pressed]}>
          <Icon name={kind === 'text' ? 'channels' : 'headphones'} size={19} />
          <Text style={[styles.channelText, styles.channelName]}>{channel.name}</Text>
          {kind === 'text' && hasMention ? (
            <UnreadBadge label="@" accessibilityLabel="Menciones pendientes" mention />
          ) : kind === 'text' && unread ? (
            <UnreadBadge label="Sin leer" accessible={false} />
          ) : null}
        </Pressable>
        {canManageChannels && (
          <>
            <ServerButton
              title="Editar"
              accessibilityLabel={`Editar canal de ${kindLabel} ${channel.name}`}
              disabled={managementDisabled}
              onPress={edit}
            />
            <ServerButton
              title="Reordenar"
              accessibilityLabel={`Reordenar canal de ${kindLabel} ${channel.name}`}
              disabled={managementDisabled}
              onPress={move}
            />
            <ServerButton
              title="Eliminar"
              accessibilityLabel={`Eliminar canal de ${kindLabel} ${channel.name}`}
              destructive
              disabled={managementDisabled}
              onPress={remove}
            />
          </>
        )}
      </View>
      {kind === 'voice' && voicePresenceAdapter && (
        <VoicePresenceList state={presence.channels[channel.id]} retry={presence.retry} />
      )}
    </View>
  );
}

export function UnreadBadge({
  label,
  accessibilityLabel,
  accessible = true,
  mention = false,
}: {
  label: string;
  accessibilityLabel?: string;
  accessible?: boolean;
  mention?: boolean;
}) {
  return (
    <View
      accessible={accessible}
      accessibilityLabel={accessibilityLabel}
      style={[styles.unreadBadge, mention && styles.mentionBadge]}>
      <Text
        accessible={false}
        style={[styles.unreadBadgeText, mention && styles.mentionBadgeText]}>
        {label}
      </Text>
    </View>
  );
}
