import { ActivityTextInput as TextInput } from '../../components/ui/ActivityTextInput';
import {
  useActionToasts,
  useCreateChannel,
  type ServerChannel,
  type ServersAdapter,
} from '@discordia/shared';
import { useEffect } from 'react';
import { Text, View } from 'react-native';

import { ServerButton } from './ServerControls';
import { ChannelTypeSwitch } from './ChannelTypeSwitch';
import { admin } from './AdministrationUI';

type Props = {
  serverId: string;
  adapter: ServersAdapter;
  categoryId?: string;
  cancel: () => void;
  created: (channel: ServerChannel) => void;
  onBusyChange?: (busy: boolean) => void;
};

export function CreateChannelForm({
  serverId,
  adapter,
  categoryId,
  cancel,
  created,
  onBusyChange,
}: Props) {
  const publish = useActionToasts()?.publish;
  const form = useCreateChannel(
    serverId,
    channel => {
      publish?.(`Canal ${channel.name} creado.`);
      created(channel);
    },
    adapter,
    categoryId,
  );
  useEffect(() => {
    onBusyChange?.(form.busy);
  }, [form.busy, onBusyChange]);
  return (
    <View style={admin.divider}>
      <Text accessibilityRole="header" style={admin.title}>
        Nuevo canal
      </Text>
      <TextInput
        accessibilityLabel="Nombre del canal"
        placeholder="Nombre"
        autoFocus
        autoCapitalize="none"
        autoCorrect={false}
        value={form.name}
        onChangeText={form.setName}
        editable={!form.busy}
        placeholderTextColor="#A6A6B8"
        style={admin.input}
      />
      <ChannelTypeSwitch value={form.kind} onChange={form.setKind} disabled={form.busy} />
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
          title={form.busy ? 'Creando…' : 'Crear canal'}
          primary
          disabled={form.busy}
          onPress={() => void form.submit()}
        />
      </View>
    </View>
  );
}
