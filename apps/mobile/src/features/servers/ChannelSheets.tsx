import {
  useCreateCategory,
  useCreateChannel,
  useDeleteChannel,
  useMoveChannel,
  useReorderNavigation,
  useUpdateChannel,
  type ChannelKind,
  type ServerChannel,
  type ServerDetail,
  type ServersAdapter,
} from '@discordia/shared';
import { View } from 'react-native';

import { Button, Field } from '../../design/primitives';
import { SheetAction } from '../../design/Sheet';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { haptic } from '../../platform/haptics';
import { FormError } from '../auth/LoginView';
import { channelStep, groupChannels } from './navigationModel';

/** What every channel form needs: where it writes and what to do afterwards. */
type Target = {
  serverId: string;
  adapter: ServersAdapter;
  /** Called after Servers confirms the write, with the notice to show. */
  onDone: (notice: string) => void;
};

type KindPickerProps = { kind: ChannelKind; onChange: (kind: ChannelKind) => void };

function KindPicker({ kind, onChange }: KindPickerProps) {
  const { spacing } = useTheme();
  return (
    <View style={{ flexDirection: 'row', gap: spacing.sm }}>
      <View style={{ flex: 1 }}>
        <SheetAction
          icon="hash"
          label="Texto"
          selected={kind === 'text'}
          onPress={() => onChange('text')}
        />
      </View>
      <View style={{ flex: 1 }}>
        <SheetAction
          icon="volume"
          label="Voz"
          selected={kind === 'voice'}
          onPress={() => onChange('voice')}
        />
      </View>
    </View>
  );
}

export function CreateChannelForm({
  serverId,
  adapter,
  onDone,
  categoryId,
}: Target & { categoryId?: string }) {
  const form = useCreateChannel(
    serverId,
    () => onDone('Canal creado.'),
    adapter,
    categoryId,
  );
  return (
    <>
      <KindPicker kind={form.kind} onChange={form.setKind} />
      <Field
        label="Nombre del canal"
        value={form.name}
        onChangeText={form.setName}
        error={form.nameError}
        autoCapitalize="none"
        maxLength={100}
      />
      <Field
        label="Tema (opcional)"
        value={form.topic}
        onChangeText={form.setTopic}
        error={form.topicError}
        maxLength={1024}
      />
      <Button label="Crear canal" busy={form.busy} onPress={() => void form.submit()} />
      <FormError message={form.error} />
    </>
  );
}

export function CreateCategoryForm({ serverId, adapter, onDone }: Target) {
  const form = useCreateCategory(serverId, () => onDone('Categoría creada.'), adapter);
  return (
    <>
      <Field
        label="Nombre de la categoría"
        value={form.name}
        onChangeText={form.setName}
        error={form.nameError}
        maxLength={100}
        onSubmitEditing={() => void form.submit()}
      />
      <Button
        label="Crear categoría"
        busy={form.busy}
        onPress={() => void form.submit()}
      />
      <FormError message={form.error} />
    </>
  );
}

type ChannelTarget = Target & { channel: ServerChannel };

export function EditChannelForm({ serverId, adapter, onDone, channel }: ChannelTarget) {
  const form = useUpdateChannel(
    serverId,
    channel,
    () => onDone('Canal actualizado.'),
    adapter,
  );
  return (
    <>
      <Field
        label="Nombre del canal"
        value={form.name}
        onChangeText={form.setName}
        error={form.nameError}
        autoCapitalize="none"
        maxLength={100}
      />
      <Field
        label="Tema"
        value={form.topic}
        onChangeText={form.setTopic}
        error={form.topicError}
        maxLength={1024}
      />
      <Button label="Guardar" busy={form.busy} onPress={() => void form.submit()} />
      <FormError message={form.error} />
    </>
  );
}

/**
 * Reposition a channel: one step up or down inside its group, or into another
 * category. Each tap is one command checked against the revision on screen;
 * when someone else reordered first, Servers rejects it and the message asks
 * for a refresh instead of guessing the intended place.
 */
export function MoveChannel({
  adapter,
  onDone,
  channel,
  detail,
}: Omit<ChannelTarget, 'serverId'> & { detail: ServerDetail }) {
  const { colors } = useTheme();
  const moved = () => onDone('Canal movido.');
  const order = useReorderNavigation(detail, moved, adapter);
  const placement = useMoveChannel(detail.id, channel, moved, adapter);
  const up = channelStep(detail, channel.id, 'up');
  const down = channelStep(detail, channel.id, 'down');
  const busy = order.busy || placement.busy;
  const current = channel.categoryId ?? null;
  return (
    <>
      <SheetAction
        icon="arrowUp"
        label="Subir"
        disabled={!up || busy}
        onPress={() => {
          if (!up) return;
          haptic('step');
          void order.reorder(up);
        }}
      />
      <SheetAction
        icon="arrowDown"
        label="Bajar"
        disabled={!down || busy}
        onPress={() => {
          if (!down) return;
          haptic('step');
          void order.reorder(down);
        }}
      />
      <Text style={{ color: colors.textMuted, fontWeight: '700' }}>Mover a</Text>
      {groupChannels(detail).map(group => (
        <SheetAction
          key={group.id ?? 'general'}
          label={group.name}
          selected={group.id === current}
          disabled={group.id === current || busy}
          onPress={() => void placement.move(group.id)}
        />
      ))}
      <FormError message={order.error || placement.error} />
    </>
  );
}

/** Deleting asks for the exact channel name, which Servers compares again. */
export function DeleteChannelForm({ serverId, adapter, onDone, channel }: ChannelTarget) {
  const { colors } = useTheme();
  const form = useDeleteChannel(
    serverId,
    channel,
    () => onDone('Canal eliminado.'),
    adapter,
  );
  return (
    <>
      <Text style={{ color: colors.text }}>
        Se va a eliminar #{channel.name} con todos sus mensajes. Esto no se puede
        deshacer. Escribí el nombre del canal para confirmar.
      </Text>
      <Field
        label="Nombre del canal"
        value={form.confirmation}
        onChangeText={form.setConfirmation}
        autoCapitalize="none"
        autoCorrect={false}
      />
      <Button
        variant="danger"
        label="Eliminar canal"
        busy={form.busy}
        disabled={form.confirmation !== channel.name}
        onPress={() => void form.submit()}
      />
      <FormError message={form.error} />
    </>
  );
}
