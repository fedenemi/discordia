import { ActivityTextInput as TextInput } from '../../components/ui/ActivityTextInput';
import {
  useActionToasts,
  useDeleteChannel,
  type ServerChannel,
  type ServersAdapter,
} from '@discordia/shared';
import { useEffect } from 'react';
import { admin } from './AdministrationUI';
import { Text, View } from 'react-native';

import { ServerButton } from './ServerControls';
import { styles } from './styles';

type Props = Readonly<{
  serverId: string;
  channel: ServerChannel;
  adapter: ServersAdapter;
  cancel: () => void;
  deleted: () => void;
  refresh: () => void;
  onBusyChange?: (busy: boolean) => void;
}>;

/** The inline confirmation collects the name required by Servers on Android, where
 * the system alert cannot contain a text field. Its button is only a UI guard:
 * Servers rechecks permission and the name before fencing the channel.
 */
export function DeleteChannelConfirmation(props: Props) {
  const { serverId, channel, adapter, cancel, deleted, refresh, onBusyChange } = props;
  const publish = useActionToasts()?.publish;
  const form = useDeleteChannel(
    serverId,
    channel,
    () => {
      publish?.(`Canal ${channel.name} retirado. Su historial se está borrando.`);
      deleted();
    },
    adapter,
  );
  useEffect(() => {
    onBusyChange?.(form.busy);
  }, [form.busy, onBusyChange]);
  const title =
    channel.kind === 'text'
      ? `¿Eliminar #${channel.name}?`
      : `¿Eliminar el canal de voz ${channel.name}?`;
  return (
    <View style={admin.divider}>
      <Text accessibilityRole="header" style={styles.subtitle}>
        {title}
      </Text>
      <Text style={styles.text}>
        El canal dejará de aparecer enseguida. Su historial se borrará en segundo plano y
        no se podrá recuperar.
      </Text>
      <Text nativeID="delete-channel-name-label" style={styles.fieldLabel}>
        Escribí {channel.name} para confirmar
      </Text>
      <TextInput
        accessibilityLabel="Nombre del canal para confirmar la eliminación"
        accessibilityLabelledBy="delete-channel-name-label"
        autoCapitalize="none"
        autoCorrect={false}
        editable={!form.busy}
        value={form.confirmation}
        onChangeText={form.setConfirmation}
        style={styles.input}
      />
      {Boolean(form.error) && (
        <Text accessibilityRole="alert" style={styles.error}>
          {form.error}
        </Text>
      )}
      <ServerButton title="Cancelar" disabled={form.busy} onPress={cancel} />
      {Boolean(form.error) && (
        <ServerButton title="Reintentar canales" disabled={form.busy} onPress={refresh} />
      )}
      <ServerButton
        title={form.busy ? 'Eliminando canal…' : 'Eliminar canal'}
        destructive
        disabled={form.busy || form.confirmation !== channel.name}
        onPress={() => void form.submit()}
      />
    </View>
  );
}
