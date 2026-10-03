import { Text, TextInput, View } from 'react-native';
import {
  useUpdateChannel,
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
  updated: (channel: ServerChannel) => void;
}>;

export function EditChannelForm({ serverId, channel, adapter, cancel, updated }: Props) {
  const form = useUpdateChannel(serverId, channel, updated, adapter);
  return (
    <View style={styles.channelForm}>
      <View style={styles.formHeading}>
        <Text style={styles.eyebrow}>EDITAR CANAL</Text>
        <Text accessibilityRole="header" style={styles.subtitle}>
          Editar {channel.name}
        </Text>
        <Text style={styles.text}>
          Modificá el nombre o el tema de este canal.
        </Text>
      </View>

      <Text nativeID="edit-channel-name-label" style={styles.fieldLabel}>
        Nombre del canal
      </Text>
      <TextInput
        accessibilityLabel="Nombre del canal"
        accessibilityLabelledBy="edit-channel-name-label"
        accessibilityHint="Hasta 100 caracteres; se guardará en minúsculas"
        autoCapitalize="none"
        autoCorrect={false}
        value={form.name}
        onChangeText={form.setName}
        editable={!form.busy}
        placeholderTextColor="#A6A6B8"
        style={[styles.input, Boolean(form.nameError) && styles.invalid]}
        returnKeyType="next"
      />
      <Text style={styles.hint}>Hasta 100 caracteres. Se guardará en minúsculas.</Text>
      {Boolean(form.nameError) && (
        <Text accessibilityRole="alert" style={styles.error}>
          {form.nameError}
        </Text>
      )}

      <Text nativeID="edit-channel-topic-label" style={styles.fieldLabel}>
        Tema (opcional)
      </Text>
      <TextInput
        accessibilityLabel="Tema del canal"
        accessibilityLabelledBy="edit-channel-topic-label"
        accessibilityHint="Hasta 1024 caracteres"
        value={form.topic}
        onChangeText={form.setTopic}
        editable={!form.busy}
        multiline
        numberOfLines={4}
        placeholder="Contá para qué se usa este canal"
        placeholderTextColor="#A6A6B8"
        style={[
          styles.input,
          styles.textarea,
          Boolean(form.topicError) && styles.invalid,
        ]}
        textAlignVertical="top"
      />
      <Text style={styles.hint}>Hasta 1024 caracteres.</Text>
      {Boolean(form.topicError) && (
        <Text accessibilityRole="alert" style={styles.error}>
          {form.topicError}
        </Text>
      )}

      {Boolean(form.error) && (
        <Text accessibilityRole="alert" style={styles.error}>
          {form.error}
        </Text>
      )}
      <View style={styles.formActions}>
        <ServerButton title="Cancelar" disabled={form.busy} onPress={cancel} />
        <ServerButton
          title={form.busy ? 'Guardando…' : 'Guardar cambios'}
          primary
          disabled={form.busy}
          onPress={() => void form.submit()}
        />
      </View>
    </View>
  );
}

