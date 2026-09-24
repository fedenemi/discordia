import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  useDeleteChannel,
  type ServerChannel,
  type ServersAdapter,
} from '@discordia/shared';
import { ServerButton } from './ServerControls';
import { styles } from './styles';

type Props = Readonly<{
  serverId: string;
  channel: ServerChannel;
  adapter: ServersAdapter;
  cancel: () => void;
  deleted: () => void;
  refresh: () => void;
}>;

/** The native dialog collects the name required by Servers on Android, where
 * the system alert cannot contain a text field. Its button is only a UI guard:
 * Servers rechecks permission and the name before fencing the channel.
 */
export function DeleteChannelConfirmation(props: Props) {
  const { serverId, channel, adapter, cancel, deleted, refresh } = props;
  const form = useDeleteChannel(serverId, channel, deleted, adapter);
  const title =
    channel.kind === 'text'
      ? `¿Eliminar #${channel.name}?`
      : `¿Eliminar el canal de voz ${channel.name}?`;
  return (
    <Modal
      visible
      transparent
      animationType="fade"
      onRequestClose={() => {
        if (!form.busy) cancel();
      }}>
      <KeyboardAvoidingView
        style={styles.modalBackdrop}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <View accessibilityViewIsModal style={styles.modalFrame}>
          <ScrollView
            contentContainerStyle={styles.modalContent}
            keyboardShouldPersistTaps="handled">
            <Text accessibilityRole="header" style={styles.subtitle}>
              {title}
            </Text>
            <Text style={styles.text}>
              El canal dejará de aparecer enseguida. Su historial se borrará en segundo
              plano y no se podrá recuperar.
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
            <ServerButton
              title="Actualizar canales"
              disabled={form.busy}
              onPress={refresh}
            />
            <ServerButton
              title={form.busy ? 'Eliminando canal…' : 'Eliminar canal'}
              destructive
              disabled={form.busy}
              onPress={() => void form.submit()}
            />
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
