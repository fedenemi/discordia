import { ActivityTextInput as TextInput } from '../../components/ui/ActivityTextInput';
import { ActionToast } from '../../components/ui/ActionToast';
import {
  useActionToasts,
  useCreateCategory,
  useReorderNavigation,
  type ServerChannel,
  type ServerDetail,
} from '@discordia/shared';
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';

import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { Sheet } from '../../components/ui/Sheet';
import { Icon } from '../../components/ui/Icon';
import { mobileServersAdapter } from '../../core/mobileServersAdapter';
import { admin, AdminIconButton, AdminSearchSelect } from './AdministrationUI';
import { CreateChannelForm } from './CreateChannelForm';
import { EditChannelForm } from './EditChannelForm';
import { DeleteChannelConfirmation } from './DeleteChannelConfirmation';
import { ServerButton } from './ServerControls';
import { ChannelPermissionsPanel } from './ChannelPermissionsPanel';

type Action =
  | { type: 'create'; categoryId: string | null }
  | { type: 'edit' | 'delete' | 'move'; channel: ServerChannel }
  | { type: 'category' };
type Props = {
  server: ServerDetail;
  stale: boolean;
  refresh: () => void;
  deleted: (id: string) => void;
  open: (id: string) => void;
};
type Context = Props & {
  action?: Action;
  setAction: (action?: Action) => void;
  close: () => void;
  ordering: ReturnType<typeof useReorderNavigation>;
  locked: boolean;
  setBusy: (busy: boolean) => void;
};
type Category = { id: string | null; name: string; position: number };

/** Reuse Shared's versioned commands, retaining one dispatched form at a time.
 * Touch placement controls avoid a precise drag inside the scrolling workspace.
 * The parent removes channels only after an acknowledged deletion.
 */
function useChannelManagement(props: Props) {
  const publish = useActionToasts()?.publish;
  const [action, setAction] = useState<Action>();
  const [busy, setBusy] = useState(false);
  const ordering = useReorderNavigation(
    props.server,
    () => {
      publish?.('Orden de navegación actualizado.');
      setBusy(false);
      setAction(undefined);
      props.refresh();
    },
    mobileServersAdapter,
  );
  const close = () => {
    if (!busy) setAction(undefined);
  };
  const locked = props.stale || busy || ordering.busy;
  // Retire a vanished target before presenting its form again. No external
  // subscription is involved, so this adjustment belongs to the render owner.
  if (
    action &&
    !busy &&
    (!props.server.canDeleteChannels ||
      ('channel' in action &&
        !props.server.channels.some(channel => channel.id === action.channel.id)))
  )
    setAction(undefined);
  return { ...props, action, setAction, ordering, locked, close, setBusy };
}

export function ChannelManagementBoard(props: Props) {
  const context = useChannelManagement(props);
  return (
    <>
      <ChannelPermissionsPanel
        server={props.server}
        stale={props.stale}
        refresh={props.refresh}
      />
      <ChannelBoardCards {...context} />
      <ChannelEditDialog {...context} />
    </>
  );
}

function ChannelBoardCards(props: Context) {
  const { action, ordering, locked, setAction, setBusy, close } = props;
  const context = props;
  return (
    <View
      collapsable={false}
      style={[admin.workspace, action?.type === 'edit' && { filter: [{ blur: 6 }] }]}
      pointerEvents={action?.type === 'edit' ? 'none' : 'auto'}
      importantForAccessibility={
        action?.type === 'edit' ? 'no-hide-descendants' : 'auto'
      }>
      {ordering.busy && (
        <Text accessibilityLiveRegion="polite" style={admin.muted}>
          Guardando orden…
        </Text>
      )}
      {Boolean(ordering.error) && <ActionToast message={ordering.error} />}
      {[{ id: null, name: 'General', position: 0 }, ...props.server.categories].map(
        category => (
          <ChannelSection
            key={category.id ?? 'general'}
            {...context}
            category={category}
          />
        ),
      )}
      {action?.type === 'category' ? (
        <CategoryForm
          serverId={props.server.id}
          cancel={close}
          onBusyChange={setBusy}
          created={() => {
            setBusy(false);
            setAction(undefined);
            props.refresh();
          }}
        />
      ) : (
        props.server.canDeleteChannels && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Crear sección"
            disabled={locked}
            style={[admin.dashed, locked && admin.disabled]}
            onPress={() => setAction({ type: 'category' })}>
            <Text style={admin.plus}>+</Text>
          </Pressable>
        )
      )}
    </View>
  );
}

function ChannelEditDialog(props: Context) {
  const { action, close, setBusy, setAction } = props;
  if (action?.type !== 'edit') return null;
  return (
    <Sheet title="Editar canal" close={close} locked={props.locked}>
      <EditChannelForm
        key={action.channel.id}
        serverId={props.server.id}
        channel={action.channel}
        adapter={mobileServersAdapter}
        cancel={close}
        onBusyChange={setBusy}
        updated={() => {
          setBusy(false);
          setAction(undefined);
          props.refresh();
        }}
      />
    </Sheet>
  );
}

function ChannelSection(props: Context & { category: Category }) {
  const { category, server, action, locked, setAction } = props;
  const channels = server.channels.filter(
    channel => (channel.categoryId ?? null) === category.id,
  );
  return (
    <View style={admin.card}>
      <CategoryHeading {...props} />
      {channels.map(channel => (
        <ChannelRow key={channel.id} {...props} channel={channel} />
      ))}
      {action?.type === 'create' && action.categoryId === category.id ? (
        <CreateChannelForm
          serverId={server.id}
          adapter={mobileServersAdapter}
          categoryId={category.id ?? undefined}
          cancel={props.close}
          onBusyChange={props.setBusy}
          created={() => {
            props.setBusy(false);
            setAction(undefined);
            props.refresh();
          }}
        />
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Crear canal en ${category.name}`}
          disabled={locked}
          style={[admin.dashed, locked && admin.disabled]}
          onPress={() => setAction({ type: 'create', categoryId: category.id })}>
          <Text style={admin.plus}>+</Text>
        </Pressable>
      )}
    </View>
  );
}

function CategoryHeading(props: Context & { category: Category }) {
  const { category, server, locked } = props;
  const channels = server.channels.filter(
    channel => (channel.categoryId ?? null) === category.id,
  );
  return (
    <View style={admin.row}>
      <Text accessibilityRole="header" style={[admin.title, admin.grow]}>
        {category.name}
      </Text>
      <Text style={admin.badge}>{channels.length}</Text>
      {category.id && server.canDeleteChannels && (
        <>
          <AdminIconButton
            icon="up"
            label={`Subir sección ${category.name}`}
            disabled={locked || category.position === 0}
            onPress={() =>
              void props.ordering.reorder({
                resourceType: 'category',
                resourceId: category.id!,
                position: category.position - 1,
              })
            }
          />
          <AdminIconButton
            icon="down"
            label={`Bajar sección ${category.name}`}
            disabled={locked || category.position + 1 >= server.categories.length}
            onPress={() =>
              void props.ordering.reorder({
                resourceType: 'category',
                resourceId: category.id!,
                position: category.position + 1,
              })
            }
          />
        </>
      )}
    </View>
  );
}

function ChannelRow(props: Context & { channel: ServerChannel }) {
  const { channel, server, action, locked, setAction } = props;
  const selected = action && 'channel' in action && action.channel.id === channel.id;
  return (
    <View style={admin.workspace}>
      <View style={[admin.row, { flexWrap: 'wrap' }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Abrir canal ${channel.name}`}
          disabled={locked}
          onPress={() => props.open(channel.id)}
          style={[admin.row, admin.grow, { minHeight: 48, minWidth: 100 }]}>
          <Icon name={channel.kind === 'text' ? 'channels' : 'headphones'} size={18} />
          <Text numberOfLines={1} ellipsizeMode="tail" style={[admin.body, admin.grow]}>
            {channel.name}
          </Text>
        </Pressable>
        {server.canDeleteChannels && (
          <ChannelActions channel={channel} locked={locked} select={setAction} />
        )}
      </View>
      {selected && action.type === 'delete' && (
        <DeleteChannelConfirmation
          serverId={server.id}
          channel={channel}
          adapter={mobileServersAdapter}
          cancel={props.close}
          onBusyChange={props.setBusy}
          refresh={props.refresh}
          deleted={() => {
            props.setBusy(false);
            props.deleted(channel.id);
            setAction(undefined);
            props.refresh();
          }}
        />
      )}
      {selected && action.type === 'move' && <MoveChannel {...props} />}
    </View>
  );
}

function ChannelActions({
  channel,
  locked,
  select,
}: {
  channel: ServerChannel;
  locked: boolean;
  select: Context['setAction'];
}) {
  const commands = [
    { type: 'move', label: 'Mover' },
    { type: 'edit', label: 'Editar' },
    { type: 'delete', label: 'Eliminar' },
  ] as const;
  return (
    <View style={admin.row}>
      {commands.map(command => (
        <AdminIconButton
          key={command.type}
          icon={command.type}
          label={`${command.label} canal ${channel.name}`}
          disabled={locked}
          onPress={() => select({ type: command.type, channel })}
        />
      ))}
    </View>
  );
}

function MoveChannel({
  channel,
  server,
  ordering,
  close,
  locked,
}: Context & { channel: ServerChannel }) {
  const categoryId = channel.categoryId ?? null;
  const length = server.channels.filter(
    item => (item.categoryId ?? null) === categoryId,
  ).length;
  return (
    <View style={admin.divider}>
      <View style={admin.wrap}>
        {([-1, 1] as const).map(delta => (
          <AdminIconButton
            key={delta}
            icon={delta < 0 ? 'up' : 'down'}
            label={`${delta < 0 ? 'Subir' : 'Bajar'} canal ${channel.name}`}
            disabled={
              locked || channel.position + delta < 0 || channel.position + delta >= length
            }
            onPress={() =>
              void ordering.reorder({
                resourceType: 'channel',
                resourceId: channel.id,
                categoryId,
                position: channel.position + delta,
              })
            }
          />
        ))}
        <AdminIconButton
          icon="close"
          label="Cancelar movimiento"
          disabled={ordering.busy}
          onPress={close}
        />
      </View>
      <AdminSearchSelect
        label="Mover a una sección"
        disabled={locked}
        options={[{ id: '', name: 'General' }, ...server.categories]
          .filter(item => (item.id || null) !== categoryId)
          .map(item => ({ id: item.id, label: item.name }))}
        onSelect={id =>
          void ordering.reorder({
            resourceType: 'channel',
            resourceId: channel.id,
            categoryId: id || null,
            position: server.channels.filter(
              item => (item.categoryId ?? null) === (id || null),
            ).length,
          })
        }
      />
    </View>
  );
}

function CategoryForm({
  serverId,
  cancel,
  created,
  onBusyChange,
}: {
  serverId: string;
  cancel: () => void;
  created: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const publish = useActionToasts()?.publish;
  const form = useCreateCategory(
    serverId,
    () => {
      publish?.('Sección creada correctamente.');
      created();
    },
    mobileServersAdapter,
  );
  useEffect(() => {
    onBusyChange(form.busy);
  }, [form.busy, onBusyChange]);
  return (
    <View style={admin.card}>
      <TextInput
        accessibilityLabel="Nombre de la sección"
        placeholder="Nombre de la sección"
        autoFocus
        placeholderTextColor="#A6A6B8"
        style={admin.input}
        value={form.name}
        onChangeText={form.setName}
        editable={!form.busy}
        returnKeyType="done"
        onSubmitEditing={() => {
          if (!form.busy) void form.submit();
        }}
      />
      {Boolean(form.nameError || form.error) && (
        <Text accessibilityRole="alert" style={admin.error}>
          {form.nameError || form.error}
        </Text>
      )}
      <View style={admin.wrap}>
        <ServerButton title="Cancelar" disabled={form.busy} onPress={cancel} />
        <ServerButton
          title={form.busy ? 'Creando…' : 'Crear sección'}
          primary
          disabled={form.busy}
          onPress={() => void form.submit()}
        />
      </View>
    </View>
  );
}
