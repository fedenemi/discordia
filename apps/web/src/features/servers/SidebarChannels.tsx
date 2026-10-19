import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type KeyboardEvent,
  type Dispatch,
  type SetStateAction,
} from 'react';
import type {
  ServerChannel,
  ServerDetail,
  ServersAdapter,
  ServerUnreadSnapshot,
  VoicePresenceAdapter,
  RefreshSessionHandler,
  useVoicePresence,
} from '@discordia/shared';
import { ChannelGroups, type SidebarMenuItem } from './ChannelGroups';
import {
  ChannelSidebarMenu,
  type SidebarMenuTarget,
} from './ChannelSidebarMenu';
import {
  SidebarChannelCreation,
  type SidebarCreation,
} from './SidebarChannelCreation';
import { EditChannelForm } from './EditChannelForm';
import { DeleteChannelConfirmation } from './DeleteChannelConfirmation';
import { useChannelDragging } from './channelDragging';
import './sidebar-channels.css';

type Props = {
  server: ServerDetail;
  adapter: ServersAdapter;
  disabled: boolean;
  hidden?: boolean;
  ownAvatarUrl?: string | null;
  unread?: ServerUnreadSnapshot;
  selectedChannelId?: string;
  openChannel: (id: string) => void;
  refresh: () => void;
  voicePresenceAdapter?: VoicePresenceAdapter;
  voicePresence?: ReturnType<typeof useVoicePresence>;
  refreshSession?: RefreshSessionHandler;
};
type Action =
  | { kind: 'create'; target: SidebarCreation; open: boolean }
  | { kind: 'edit'; channel: ServerChannel; open: boolean }
  | { kind: 'delete'; channel: ServerChannel }
  | null;

/** The sidebar shares current forms and versioned mutations with administration.
 * One action owns its captured target until dismissal completes. Acknowledged
 * deletion filters its UUID even when navigation refresh fails. Conversation,
 * presence and call ownership stay with the existing server workspace.
 */
export function SidebarChannels(props: Props) {
  const state = useSidebarActions(props);
  return (
    <div
      className="sidebar-channel-controls"
      onContextMenu={state.rootMenu}
      onKeyDown={(event) => {
        if (
          event.key === 'ContextMenu' ||
          (event.shiftKey && event.key === 'F10')
        )
          state.rootMenu(event);
      }}
    >
      <div
        ref={state.heading}
        className="server-panel-title"
        title={props.server.name}
        tabIndex={0}
      >
        <strong>{props.server.name}</strong>
      </div>
      <p className="server-panel-caption">CANALES</p>
      <ChannelGroups
        {...props}
        server={{
          ...props.server,
          channels: props.server.channels.filter(
            (channel) => !state.deletedIds.includes(channel.id),
          ),
        }}
        disabled={props.disabled || Boolean(state.drag.movingId)}
        management={false}
        collapsible
        reordered={props.refresh}
        onEdit={() => undefined}
        onDelete={() => undefined}
        sidebar={{
          enabled: state.enabled,
          drag: state.drag,
          menu: state.openMenu,
          refresh: props.refresh,
        }}
      />
      {state.menu && (
        <SidebarMenu {...props} state={state} target={state.menu} />
      )}
      <SidebarAction {...props} state={state} />
    </div>
  );
}

function useSidebarActions(props: Props) {
  const [menu, setMenu] = useState<SidebarMenuTarget | null>(null);
  const [action, setAction] = useState<Action>(null);
  const [deletedIds, setDeletedIds] = useState<string[]>([]);
  const heading = useRef<HTMLDivElement>(null);
  const deleteTrigger = useRef<HTMLElement | null>(null);
  const allowed = Boolean(
    props.server.canDeleteChannels && !props.disabled && !props.hidden,
  );
  const drag = useChannelDragging(!allowed || Boolean(action));
  const enabled = allowed && !action && !drag.movingId;
  useSidebarScope(props, action, setAction, setMenu);
  const openMenu = (event: MenuEvent, item: SidebarMenuItem) => {
    if (enabled) setMenu(sidebarMenuTarget(event, item));
  };
  const rootMenu = (event: MenuEvent) =>
    openMenu(event, { categoryId: null, categoryName: props.server.name });
  const dismiss = () =>
    setAction((current) =>
      current && current.kind !== 'delete' ? { ...current, open: false } : null,
    );
  return {
    menu,
    setMenu,
    action,
    setAction,
    deletedIds,
    setDeletedIds,
    heading,
    deleteTrigger,
    drag,
    enabled: Boolean(enabled),
    openMenu,
    rootMenu,
    dismiss,
  };
}
type Model = ReturnType<typeof useSidebarActions>;
type MenuEvent = MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>;

function sidebarMenuTarget(
  event: MenuEvent,
  item: SidebarMenuItem,
): SidebarMenuTarget | null {
  if (
    event.target instanceof Element &&
    event.target.closest('input, textarea, select, form, .voice-presence')
  )
    return null;
  event.preventDefault();
  event.stopPropagation();
  const trigger =
    (event.target instanceof Element
      ? event.target.closest<HTMLElement>('button, [tabindex]')
      : null) ??
    event.currentTarget.querySelector<HTMLElement>('button, [tabindex]') ??
    event.currentTarget;
  const bounds = trigger.getBoundingClientRect();
  return {
    ...item,
    trigger,
    x: 'clientX' in event ? event.clientX : bounds.left,
    y: 'clientY' in event ? event.clientY : bounds.bottom,
  };
}

/** Refresh retires inaccessible targets; closing a dialog retains its exit owner. */
function useSidebarScope(
  props: Props,
  action: Action,
  setAction: Dispatch<SetStateAction<Action>>,
  setMenu: Dispatch<SetStateAction<SidebarMenuTarget | null>>,
) {
  useEffect(() => {
    if (props.disabled || props.hidden || !props.server.canDeleteChannels)
      setMenu(null);
    if (props.hidden || !props.server.canDeleteChannels) {
      setAction((current) =>
        current && current.kind !== 'delete'
          ? { ...current, open: false }
          : !props.server.canDeleteChannels
            ? null
            : current,
      );
    }
  }, [
    props.hidden,
    props.disabled,
    props.server.canDeleteChannels,
    setMenu,
    setAction,
  ]);
  useEffect(() => {
    if (props.disabled || !action || action.kind === 'create') return;
    if (
      !props.server.channels.some((channel) => channel.id === action.channel.id)
    ) {
      if (action.kind === 'delete') setAction(null);
      else if (action.open) setAction({ ...action, open: false });
    }
  }, [props.server.channels, props.disabled, action, setAction]);
}

function SidebarMenu(
  props: Props & { state: Model; target: SidebarMenuTarget },
) {
  const { state, target } = props;
  return (
    <ChannelSidebarMenu
      target={target}
      categories={props.server.categories}
      close={() => state.setMenu(null)}
      createSection={() =>
        state.setAction({
          kind: 'create',
          target: { kind: 'section', categoryId: null },
          open: true,
        })
      }
      createChannel={() =>
        state.setAction({
          kind: 'create',
          target: { kind: 'channel', categoryId: target.categoryId },
          open: true,
        })
      }
      edit={() => {
        if (target.channel)
          state.setAction({
            kind: 'edit',
            channel: target.channel,
            open: true,
          });
      }}
      remove={() => {
        if (target.channel) {
          state.deleteTrigger.current = target.trigger;
          state.setAction({ kind: 'delete', channel: target.channel });
        }
      }}
      move={(destination) => {
        if (target.channel && target.move)
          void state.drag
            .move(target.channel.id, target.move, destination)
            .finally(() =>
              requestAnimationFrame(() => state.heading.current?.focus()),
            );
      }}
    />
  );
}

function SidebarAction(props: Props & { state: Model }) {
  const { state } = props;
  const action = state.action;
  if (!action) return null;
  if (action.kind === 'create')
    return (
      <SidebarChannelCreation
        target={action.target}
        serverId={props.server.id}
        adapter={props.adapter}
        open={action.open && !props.hidden}
        cancel={state.dismiss}
        onClosed={() => state.setAction(null)}
        created={() => {
          state.dismiss();
          props.refresh();
        }}
        categoryCreated={() => {
          state.dismiss();
          props.refresh();
        }}
      />
    );
  if (action.kind === 'edit')
    return (
      <EditChannelForm
        key={action.channel.id}
        serverId={props.server.id}
        channel={action.channel}
        adapter={props.adapter}
        open={action.open && !props.hidden}
        cancel={state.dismiss}
        onClosed={() => state.setAction(null)}
        updated={() => {
          state.dismiss();
          props.refresh();
        }}
      />
    );
  return <SidebarDeletion {...props} channel={action.channel} />;
}

function SidebarDeletion({
  server,
  adapter,
  refresh,
  state,
  channel,
}: Props & { state: Model; channel: ServerChannel }) {
  return (
    <div className="sidebar-channel-confirmation">
      <DeleteChannelConfirmation
        key={channel.id}
        serverId={server.id}
        channel={channel}
        adapter={adapter}
        refresh={refresh}
        cancel={() => {
          state.setAction(null);
          requestAnimationFrame(() => state.deleteTrigger.current?.focus());
        }}
        deleted={() => {
          state.setDeletedIds((ids) => [...ids, channel.id]);
          state.setAction(null);
          refresh();
          requestAnimationFrame(() => state.heading.current?.focus());
        }}
      />
    </div>
  );
}
