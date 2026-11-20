import {
  useActionToasts,
  type InvitationRedemption,
  type ServerChannel,
  type ServerDetail,
  type ServersAdapter,
  type ServerSummary,
} from '@discordia/shared';
import type { ReactNode } from 'react';

import { Sheet, SheetAction } from '../../design/Sheet';
import {
  CreateCategoryForm,
  CreateChannelForm,
  DeleteChannelForm,
  EditChannelForm,
  MoveChannel,
} from './ChannelSheets';
import { CreateServerForm, JoinServerForm, LeaveServer } from './MembershipSheets';
import { NotificationSettings } from './NotificationSheet';

type ServerStep = 'server' | 'create-category' | 'server-notifications' | 'leave';
type ChannelStep =
  | 'channel'
  | 'channel-edit'
  | 'channel-move'
  | 'channel-notifications'
  | 'channel-delete';

/** Which sheet is open. One sheet at a time; a menu row swaps it for a form. */
export type SheetState =
  | { kind: 'add' | 'create-server' }
  | { kind: 'join'; token?: string }
  | { kind: ServerStep; serverId: string }
  | { kind: 'create-channel'; serverId: string; categoryId?: string }
  | { kind: ChannelStep; serverId: string; channelId: string };

const TITLES: Record<SheetState['kind'], string> = {
  add: 'Sumar un servidor',
  'create-server': 'Crear servidor',
  join: 'Unirme a un servidor',
  server: 'Servidor',
  'create-channel': 'Crear canal',
  'create-category': 'Crear categoría',
  'server-notifications': 'Notificaciones del servidor',
  leave: 'Salir del servidor',
  channel: 'Canal',
  'channel-edit': 'Editar canal',
  'channel-move': 'Mover canal',
  'channel-notifications': 'Notificaciones del canal',
  'channel-delete': 'Eliminar canal',
};

export type ServerSheetsProps = {
  state?: SheetState;
  onChange: (state?: SheetState) => void;
  adapter: ServersAdapter;
  redeem: InvitationRedemption;
  servers: readonly ServerSummary[];
  /** Navigation of the server on screen; channel sheets act on it. */
  detail?: ServerDetail;
  onServerCreated: (server: ServerSummary) => void;
  onJoined: (serverId: string) => void;
  onLeft: (serverId: string) => void;
  /** Reload navigation after a confirmed channel or category write. */
  onNavigationChanged: () => void;
  onMarkAllRead: () => void;
  /** Opens the full-screen server administration. */
  onOpenSettings: (serverId: string) => void;
  onOpenChannelPermissions: (serverId: string, channelId: string) => void;
};

type Open = (state: SheetState) => void;

type ServerMenuProps = { serverId: string; open: Open; props: ServerSheetsProps };

function ServerMenu({ serverId, open, props }: ServerMenuProps) {
  return (
    <>
      <SheetAction
        icon="hash"
        label="Crear canal"
        onPress={() => open({ kind: 'create-channel', serverId })}
      />
      <SheetAction
        icon="list"
        label="Crear categoría"
        onPress={() => open({ kind: 'create-category', serverId })}
      />
      <SheetAction
        icon="settings"
        label="Configuración del servidor"
        onPress={() => {
          props.onChange(undefined);
          props.onOpenSettings(serverId);
        }}
      />
      <SheetAction
        icon="bell"
        label="Notificaciones"
        onPress={() => open({ kind: 'server-notifications', serverId })}
      />
      <SheetAction
        icon="check"
        label="Marcar todo como leído"
        onPress={() => {
          props.onMarkAllRead();
          props.onChange(undefined);
        }}
      />
      {props.adapter.membership ? (
        <SheetAction
          icon="logout"
          label="Salir del servidor"
          tone="danger"
          onPress={() => open({ kind: 'leave', serverId })}
        />
      ) : null}
    </>
  );
}

type ChannelMenuProps = {
  channel: ServerChannel;
  serverId: string;
  canDelete: boolean;
  open: Open;
  onPermissions: () => void;
};

function ChannelMenu({
  channel,
  serverId,
  canDelete,
  open,
  onPermissions,
}: ChannelMenuProps) {
  const target = { serverId, channelId: channel.id };
  return (
    <>
      <SheetAction
        icon="edit"
        label="Editar canal"
        onPress={() => open({ kind: 'channel-edit', ...target })}
      />
      <SheetAction icon="lock" label="Permisos del canal" onPress={onPermissions} />
      <SheetAction
        icon="reorder"
        label="Mover"
        onPress={() => open({ kind: 'channel-move', ...target })}
      />
      <SheetAction
        icon="bell"
        label="Notificaciones"
        onPress={() => open({ kind: 'channel-notifications', ...target })}
      />
      {canDelete ? (
        <SheetAction
          icon="close"
          label="Eliminar canal"
          tone="danger"
          onPress={() => open({ kind: 'channel-delete', ...target })}
        />
      ) : null}
    </>
  );
}

/** Content for a sheet that acts on one channel of the server on screen. */
function channelContent(
  state: Extract<SheetState, { channelId: string }>,
  props: ServerSheetsProps,
  done: (notice: string) => void,
): ReactNode {
  const detail = props.detail?.id === state.serverId ? props.detail : undefined;
  const channel = detail?.channels.find(item => item.id === state.channelId);
  // The channel can vanish while its sheet is open (deleted elsewhere).
  if (!detail || !channel) return null;
  const target = {
    serverId: state.serverId,
    adapter: props.adapter,
    onDone: done,
    channel,
  };
  switch (state.kind) {
    case 'channel':
      return (
        <ChannelMenu
          channel={channel}
          serverId={state.serverId}
          canDelete={detail.canDeleteChannels === true}
          open={props.onChange}
          onPermissions={() => {
            props.onChange(undefined);
            props.onOpenChannelPermissions(state.serverId, channel.id);
          }}
        />
      );
    case 'channel-edit':
      return <EditChannelForm {...target} />;
    case 'channel-move':
      return <MoveChannel {...target} detail={detail} />;
    case 'channel-notifications':
      return <NotificationSettings serverId={state.serverId} channelId={channel.id} />;
    case 'channel-delete':
      return <DeleteChannelForm {...target} />;
  }
}

/** Content for the sheets that add a server: the choice, create and join. */
function entryContent(
  state: Exclude<SheetState, { serverId: string }>,
  props: ServerSheetsProps,
): ReactNode {
  const { onChange } = props;
  switch (state.kind) {
    case 'add':
      return (
        <>
          <SheetAction
            icon="plus"
            label="Crear un servidor"
            onPress={() => onChange({ kind: 'create-server' })}
          />
          <SheetAction
            icon="join"
            label="Unirme con una invitación"
            onPress={() => onChange({ kind: 'join' })}
          />
        </>
      );
    case 'create-server':
      return (
        <CreateServerForm adapter={props.adapter} onCreated={props.onServerCreated} />
      );
    case 'join':
      return (
        <JoinServerForm
          redeem={props.redeem}
          initialToken={state.token}
          onJoined={props.onJoined}
        />
      );
  }
}

/** Content for the sheets that act on a whole server. */
function serverContent(
  state: Extract<SheetState, { serverId: string }>,
  props: ServerSheetsProps,
  done: (notice: string) => void,
): ReactNode {
  const { adapter, onChange } = props;
  switch (state.kind) {
    case 'server':
      return <ServerMenu serverId={state.serverId} open={onChange} props={props} />;
    case 'create-channel':
      return (
        <CreateChannelForm
          serverId={state.serverId}
          categoryId={state.categoryId}
          adapter={adapter}
          onDone={done}
        />
      );
    case 'create-category':
      return (
        <CreateCategoryForm serverId={state.serverId} adapter={adapter} onDone={done} />
      );
    case 'server-notifications':
      return <NotificationSettings serverId={state.serverId} />;
    case 'leave':
      return adapter.membership ? (
        <LeaveServer
          serverId={state.serverId}
          serverName={
            props.servers.find(item => item.id === state.serverId)?.name ??
            'este servidor'
          }
          adapter={adapter.membership}
          onLeft={() => props.onLeft(state.serverId)}
        />
      ) : null;
  }
}

function sheetTitle(state: SheetState, props: ServerSheetsProps): string {
  if (state.kind === 'server') {
    return props.servers.find(item => item.id === state.serverId)?.name ?? TITLES.server;
  }
  if (state.kind === 'channel') {
    const channel = props.detail?.channels.find(item => item.id === state.channelId);
    return channel ? `#${channel.name}` : TITLES.channel;
  }
  return TITLES[state.kind];
}

/**
 * The single sheet host for everything a long press or the "+" button opens in
 * the servers tab. Keeping one host means two sheets can never stack, and a
 * menu row simply replaces the state with the form it leads to. The body is
 * keyed by kind so each form starts with fresh hook state.
 */
export function ServerSheets(props: ServerSheetsProps) {
  const { state, onChange } = props;
  const publish = useActionToasts()?.publish;

  function done(notice: string) {
    props.onNavigationChanged();
    publish?.(notice);
    onChange(undefined);
  }

  function content(): ReactNode {
    if (!state) return null;
    if ('channelId' in state) return channelContent(state, props, done);
    if ('serverId' in state) return serverContent(state, props, done);
    return entryContent(state, props);
  }

  return (
    <Sheet
      key={state?.kind ?? 'closed'}
      open={Boolean(state)}
      title={state ? sheetTitle(state, props) : ''}
      onClose={() => onChange(undefined)}>
      {content()}
    </Sheet>
  );
}
