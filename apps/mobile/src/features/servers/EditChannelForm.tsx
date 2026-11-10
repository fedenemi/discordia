import { ActivityTextInput as TextInput } from '../../components/ui/ActivityTextInput';
import {
  useActionToasts,
  useUpdateChannel,
  type ServerChannel,
  type ServersAdapter,
} from '@discordia/shared';
import { useEffect } from 'react';
import { Text, View } from 'react-native';

import { ServerButton } from './ServerControls';
import { admin } from './AdministrationUI';

type Props = {
  serverId: string;
  channel: ServerChannel;
  adapter: ServersAdapter;
  cancel: () => void;
  updated: (channel: ServerChannel) => void;
  onBusyChange?: (busy: boolean) => void;
};

export function EditChannelForm({
  serverId,
  channel,
  adapter,
  cancel,
  updated,
  onBusyChange,
}: Props) {
  const publish = useActionToasts()?.publish;
  const form = useUpdateChannel(
    serverId,
    channel,
    result => {
      publish?.(`Canal ${result.name} actualizado.`);
      updated(result);
    },
    adapter,
  );
  useEffect(() => {
    onBusyChange?.(form.busy);
  }, [form.busy, onBusyChange]);
  return (
    <View style={admin.workspace}>
      <TextInput
        accessibilityLabel="Nombre del canal"
        placeholder="Nombre"
        autoCapitalize="none"
        autoCorrect={false}
        value={form.name}
        onChangeText={form.setName}
        editable={!form.busy}
        placeholderTextColor="#A6A6B8"
        style={admin.input}
      />
      <Text style={admin.badge}>{channel.kind === 'text' ? '# Texto' : '◖◗ Voz'}</Text>
      {Boolean(form.nameError) && (
        <Text accessibilityRole="alert" style={admin.error}>
          {form.nameError}
        </Text>
      )}
      <TextInput
        accessibilityLabel="Tema del canal"
        placeholder="Tema (opcional)"
        multiline
        numberOfLines={2}
        value={form.topic}
        onChangeText={form.setTopic}
        editable={!form.busy}
        placeholderTextColor="#A6A6B8"
        style={[admin.input, { minHeight: 64 }]}
        textAlignVertical="top"
      />
      {Boolean(form.topicError || form.error) && (
        <Text accessibilityRole="alert" style={admin.error}>
          {form.topicError || form.error}
        </Text>
      )}
      <View style={admin.wrap}>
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
