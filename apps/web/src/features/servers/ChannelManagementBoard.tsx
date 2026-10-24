import {
  useActionToasts,
  useReorderNavigation,
  type ServerChannel,
  type ServerDetail,
  type ServersAdapter,
  type ServerUnreadSnapshot,
} from '@discordia/shared';
import { ActionToast } from '../../components/ui/ActionToast';
import {
  useChannelDragging,
  sectionDropHandlers,
  channelDragHandlers,
  type Dragging,
  type Move,
} from './channelDragging';
import { useState } from 'react';

import { CreateChannelForm } from './CreateChannelForm';
import { CreateCategoryForm } from './CreateCategoryForm';
import './channel-board.css';

type Props = {
  server: ServerDetail;
  adapter: ServersAdapter;
  disabled: boolean;
  unread?: ServerUnreadSnapshot;
  openChannel: (id: string) => void;
  onEdit: (channel: ServerChannel) => void;
  onDelete: (channel: ServerChannel) => void;
  created: (channel: ServerChannel) => void;
  categoryCreated: (category: ServerDetail['categories'][number]) => void;
  reordered: () => void;
  refresh: () => void;
};
type Group = { id: string | null; name: string; position?: number };
export function ChannelManagementBoard(props: Props) {
  const publish = useActionToasts()?.publish;
  const ordering = useReorderNavigation(
    props.server,
    () => {
      publish?.('Orden de navegación actualizado.');
      props.reordered();
    },
    props.adapter,
  );
  const drag = useChannelDragging(props.disabled || ordering.busy);
  const groups: Group[] = [
    { id: null, name: 'General' },
    ...props.server.categories,
  ];
  return (
    <div className="channel-board" aria-label="Secciones y canales">
      {ordering.busy && (
        <p className="servers-hint" role="status" aria-live="polite">
          Guardando el nuevo orden…
        </p>
      )}
      {ordering.error && (
        <div className="servers-field-error">
          <ActionToast message={ordering.error} />
          <button
            type="button"
            onClick={() => {
              ordering.clearError();
              props.refresh();
            }}
          >
            Actualizar canales
          </button>
        </div>
      )}
      {groups.map((group) => (
        <ChannelSection
          key={group.id ?? 'general'}
          {...props}
          group={group}
          drag={drag}
          ordering={ordering}
        />
      ))}
      {props.server.canDeleteChannels && <NewSection {...props} />}
    </div>
  );
}

function ChannelSection(
  props: Props & {
    group: Group;
    drag: Dragging;
    ordering: ReturnType<typeof useReorderNavigation>;
  },
) {
  const { server, group, drag, ordering } = props;
  const disabled = props.disabled || ordering.busy || Boolean(drag.movingId);
  const [creating, setCreating] = useState(false);
  const channels = server.channels.filter(
    (channel) => (channel.categoryId ?? null) === group.id,
  );
  const canDrop = Boolean(
    server.canDeleteChannels && drag.dragged && !disabled && !drag.movingId,
  );
  return (
    <section
      className={`channel-section-card${canDrop && drag.over === group.id ? ' is-drop-target' : ''}`}
      aria-label={group.name}
      {...sectionDropHandlers(drag, group, canDrop)}
    >
      <header className="channel-section-heading">
        <h4 title={group.name}>{group.name}</h4>
        <span>{channels.length}</span>
        {group.id !== null && server.canDeleteChannels && (
          <div
            className="channel-board-order-actions"
            role="group"
            aria-label={`Orden de la categoría ${group.name}`}
          >
            <button
              type="button"
              aria-label={`Mover categoría ${group.name} hacia arriba`}
              disabled={
                disabled || group.position === undefined || group.position === 0
              }
              onClick={() => {
                if (group.id === null || group.position === undefined) return;
                void ordering.reorder({
                  resourceType: 'category',
                  resourceId: group.id,
                  position: group.position - 1,
                });
              }}
            >
              <NavigationOrderIcon direction="up" />
            </button>
            <button
              type="button"
              aria-label={`Mover categoría ${group.name} hacia abajo`}
              disabled={
                disabled ||
                group.position === undefined ||
                group.position + 1 >= server.categories.length
              }
              onClick={() => {
                if (group.id === null || group.position === undefined) return;
                void ordering.reorder({
                  resourceType: 'category',
                  resourceId: group.id,
                  position: group.position + 1,
                });
              }}
            >
              <NavigationOrderIcon direction="down" />
            </button>
          </div>
        )}
      </header>
      <ul className="channel-section-list">
        {channels.map((channel) => (
          <ChannelRow
            key={channel.id}
            {...props}
            channel={channel}
            groupSize={channels.length}
          />
        ))}
      </ul>
      {creating ? (
        <CreateChannelForm
          serverId={server.id}
          adapter={props.adapter}
          categoryId={group.id ?? undefined}
          cancel={() => setCreating(false)}
          created={(channel) => {
            setCreating(false);
            props.created(channel);
          }}
        />
      ) : (
        <AddCard
          label={`Crear canal en ${group.name}`}
          caption="Crear canal"
          disabled={disabled || Boolean(drag.movingId)}
          onClick={() => setCreating(true)}
        />
      )}
    </section>
  );
}

function NewSection(props: Props) {
  const [creating, setCreating] = useState(false);
  if (creating)
    return (
      <div className="channel-section-card channel-section-create">
        <CreateCategoryForm
          serverId={props.server.id}
          adapter={props.adapter}
          cancel={() => setCreating(false)}
          created={(category) => {
            setCreating(false);
            props.categoryCreated(category);
          }}
        />
      </div>
    );
  return (
    <AddCard
      label="Crear sección"
      caption="Crear sección"
      large
      disabled={props.disabled}
      onClick={() => setCreating(true)}
    />
  );
}

function AddCard({
  label,
  caption,
  large,
  disabled,
  onClick,
}: {
  label: string;
  caption: string;
  large?: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`channel-add-card${large ? ' channel-add-section' : ''}`}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      <span className="channel-add-plus" aria-hidden="true">
        +
      </span>
      <span>{caption}</span>
    </button>
  );
}

type RowProps = Props & {
  channel: ServerChannel;
  drag: Dragging;
  groupSize: number;
  ordering: ReturnType<typeof useReorderNavigation>;
};
function ChannelRow(props: RowProps) {
  const { server, channel, drag } = props;
  const [choosing, setChoosing] = useState(false);
  const disabled =
    props.disabled || Boolean(drag.movingId) || props.ordering.busy;
  const move = (categoryId: string | null) =>
    props.ordering.reorder({
      resourceType: 'channel',
      resourceId: channel.id,
      categoryId,
      position: server.channels.filter(
        (item) => (item.categoryId ?? null) === categoryId,
      ).length,
    });
  const canManage = Boolean(server.canDeleteChannels);
  return (
    <li
      className={`channel-board-row${drag.dragged?.channel.id === channel.id ? ' is-dragging' : ''}`}
      draggable={canManage && !disabled}
      aria-busy={props.ordering.busy}
      {...channelDragHandlers(channel, drag, move, canManage && !disabled)}
    >
      <ChannelRowHeading {...props} disabled={disabled} />
      {canManage && (
        <ChannelRowActions
          {...props}
          disabled={disabled}
          ordering={props.ordering}
          groupSize={props.groupSize}
          choose={() => setChoosing(!choosing)}
          choosing={choosing}
        />
      )}
      {choosing && canManage && (
        <ChannelMovePicker
          {...props}
          disabled={disabled}
          move={(destination) => drag.move(channel.id, move, destination)}
        />
      )}
    </li>
  );
}

function ChannelRowHeading({
  channel,
  unread,
  disabled,
  openChannel,
}: RowProps & { disabled: boolean }) {
  const isUnread =
    channel.kind === 'text' && unread?.unreadChannelIds.includes(channel.id);
  return (
    <button
      className="channel-board-open"
      type="button"
      title={channel.name}
      disabled={disabled}
      aria-label={`Abrir canal ${channel.kind === 'voice' ? 'de voz ' : ''}${channel.name}${isUnread ? ', sin leer' : ''}`}
      onClick={() => openChannel(channel.id)}
    >
      <span className="channel-board-kind" aria-hidden="true">
        {channel.kind === 'text' ? '#' : <ChannelIcon kind="voice" />}
      </span>
      <strong>{channel.name}</strong>
      {isUnread && <span className="channel-board-unread" aria-hidden="true" />}
    </button>
  );
}

function ChannelRowActions({
  channel,
  disabled,
  ordering,
  groupSize,
  choosing,
  choose,
  onEdit,
  onDelete,
}: RowProps & {
  disabled: boolean;
  ordering: ReturnType<typeof useReorderNavigation>;
  groupSize: number;
  choosing: boolean;
  choose: () => void;
}) {
  return (
    <div className="channel-board-actions">
      <div
        className="channel-board-order-actions"
        role="group"
        aria-label={`Orden del canal ${channel.name}`}
      >
        <button
          type="button"
          title="Mover canal hacia arriba"
          aria-label={`Mover canal ${channel.name} hacia arriba`}
          disabled={disabled || channel.position === 0}
          onClick={() =>
            void ordering.reorder({
              resourceType: 'channel',
              resourceId: channel.id,
              categoryId: channel.categoryId ?? null,
              position: channel.position - 1,
            })
          }
        >
          <NavigationOrderIcon direction="up" />
        </button>
        <button
          type="button"
          title="Mover canal hacia abajo"
          aria-label={`Mover canal ${channel.name} hacia abajo`}
          disabled={disabled || channel.position + 1 >= groupSize}
          onClick={() =>
            void ordering.reorder({
              resourceType: 'channel',
              resourceId: channel.id,
              categoryId: channel.categoryId ?? null,
              position: channel.position + 1,
            })
          }
        >
          <NavigationOrderIcon direction="down" />
        </button>
      </div>
      <button
        type="button"
        title="Arrastrar o mover a otra sección"
        aria-label={`Mover canal ${channel.name}`}
        aria-expanded={choosing}
        disabled={disabled}
        onClick={choose}
      >
        <ChannelIcon kind="move" />
      </button>
      <button
        type="button"
        title="Editar canal"
        aria-label={`Editar canal de ${channel.kind === 'text' ? 'texto' : 'voz'} ${channel.name}`}
        disabled={disabled}
        onClick={() => onEdit(channel)}
      >
        <ChannelIcon kind="edit" />
      </button>
      <button
        type="button"
        className="channel-board-delete"
        title="Eliminar canal"
        aria-label={`Eliminar canal de ${channel.kind === 'text' ? 'texto' : 'voz'} ${channel.name}`}
        disabled={disabled}
        onClick={() => onDelete(channel)}
      >
        <ChannelIcon kind="delete" />
      </button>
    </div>
  );
}

function ChannelMovePicker({
  channel,
  server,
  disabled,
  move,
}: RowProps & {
  disabled: boolean;
  move: Move;
}) {
  return (
    <label className="channel-board-move-picker">
      Mover a sección
      <select
        aria-label={`Categoría de ${channel.name}`}
        value={channel.categoryId ?? ''}
        disabled={disabled}
        onChange={(event) => {
          const destination = event.currentTarget.value || null;
          if (destination !== (channel.categoryId ?? null))
            void move(destination);
        }}
      >
        <option value="">General</option>
        {server.categories.map((category) => (
          <option key={category.id} value={category.id}>
            {category.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function ChannelIcon({ kind }: { kind: 'edit' | 'delete' | 'move' | 'voice' }) {
  const paths = {
    edit: 'm16 3 5 5M4 20l4-1L21 6a2 2 0 0 0-4-4L4 15l-1 6 5-2',
    delete: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',
    move: 'M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01',
    voice: 'M11 5 6 9H3v6h3l5 4V5ZM16 8a6 6 0 0 1 0 8',
  };
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={kind === 'move' ? '3' : '1.7'}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={paths[kind]} />
    </svg>
  );
}

/** Match the existing pencil/trash controls while retaining named keyboard
 * ordering actions alongside dragging. Only the shared reorder owner mutates.
 */
function NavigationOrderIcon({ direction }: { direction: 'up' | 'down' }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={direction === 'up' ? 'm6 14 6-6 6 6' : 'm6 10 6 6 6-6'} />
    </svg>
  );
}
