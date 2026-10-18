import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { Text, TextInput, View } from 'react-native';
import {
  useCreateChannel,
  type ChannelKind,
  type ServerChannel,
  type ServersAdapter,
} from '@discordia/shared';
import { ServerButton } from './ServerControls';
import { styles } from './styles';

type Props = Readonly<{
  serverId: string;
  adapter: ServersAdapter;
  cancel: () => void;
  created: (channel: ServerChannel) => void;
}>;

export function CreateChannelForm({ serverId, adapter, cancel, created }: Props) {
  const form = useCreateChannel(serverId, created, adapter);
  return (
    <View style={styles.channelForm}>
      <View style={styles.formHeading}>
        <Text style={styles.eyebrow}>NUEVO CANAL</Text>
        <Text accessibilityRole="header" style={styles.subtitle}>
          Crear un canal
        </Text>
        <Text style={styles.text}>
          Elegí un canal de texto para conversar o uno de voz para encontrarse.
        </Text>
      </View>

      <Text nativeID="channel-name-label" style={styles.fieldLabel}>
        Nombre del canal
      </Text>
      <TextInput
        accessibilityLabel="Nombre del canal"
        accessibilityLabelledBy="channel-name-label"
        accessibilityHint="Hasta 100 caracteres; se guardará en minúsculas"
        autoCapitalize="none"
        autoCorrect={false}
        value={form.name}
        onChangeText={form.setName}
        editable={!form.busy}
        placeholder="Por ejemplo, noticias"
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

      <Text style={styles.fieldLabel}>Tipo de canal</Text>
      <View style={styles.kindRow}>
        <ChannelKindButton
          kind="text"
          selected={form.kind === 'text'}
          disabled={form.busy}
          onPress={() => form.setKind('text')}
        />
        <ChannelKindButton
          kind="voice"
          selected={form.kind === 'voice'}
          disabled={form.busy}
          onPress={() => form.setKind('voice')}
        />
      </View>

      <Text nativeID="channel-topic-label" style={styles.fieldLabel}>
        Tema (opcional)
      </Text>
      <TextInput
        accessibilityLabel="Tema del canal"
        accessibilityLabelledBy="channel-topic-label"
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
          title={form.busy ? 'Creando canal…' : 'Crear canal'}
          primary
          disabled={form.busy}
          onPress={() => void form.submit()}
        />
      </View>
    </View>
  );
}

function ChannelKindButton({
  kind,
  selected,
  disabled,
  onPress,
}: {
  kind: ChannelKind;
  selected: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const title = kind === 'text' ? 'Texto' : 'Voz';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Canal de ${title.toLowerCase()}`}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.kindOption,
        selected && styles.kindOptionSelected,
        disabled && styles.disabled,
        pressed && styles.pressed,
      ]}>
      <Text style={styles.kindIcon}>{kind === 'text' ? '#' : '◖◗'}</Text>
      <View style={styles.kindCopy}>
        <Text style={styles.kindTitle}>{title}</Text>
        <Text style={styles.hint}>
          {kind === 'text' ? 'Mensajes y archivos' : 'Conversaciones en vivo'}
        </Text>
      </View>
    </Pressable>
  );
}
