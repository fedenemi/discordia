import {
  useId,
  useRef,
  useState,
  type MouseEvent,
  type KeyboardEvent,
} from 'react';
import {
  channelDragHandlers,
  sectionDropHandlers,
  type Dragging,
  type Move,
} from './channelDragging';
import {
  hasPendingChannelMention,
  useReorderNavigation,
  useVoicePresence,
  type ServerDetail,
  type ServersAdapter,
  type ServerChannel,
  type ServerUnreadSnapshot,
  type VoicePresenceAdapter,
  type RefreshSessionHandler,
} from '@discordia/shared';
import { VoicePresenceList } from './VoicePresenceList';
import { tiltCard, resetCard } from './cardHover';

export type SidebarMenuItem = {
  channel?: ServerChannel;
  categoryId: string | null;
  categoryName: string;
  move?: Move;
};
export type SidebarInteractions = {
  enabled: boolean;
  refresh: () => void;
  drag: Dragging;
  menu: (
    event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>,
    item: SidebarMenuItem,
  ) => void;
};
function menuKey(event: KeyboardEvent<HTMLElement>) {
  return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10');
}

export function ChannelGroups({
  disabled,
  server,
  ownAvatarUrl,
  adapter,
  unread,
  openChannel,
  reordered,
  onDelete,
  onEdit,
  voicePresenceAdapter,
  voicePresence,
  refreshSession,
  management = true,
  selectedChannelId,
  collapsible = false,
  sidebar,
}: {
  disabled?: boolean;
  server: ServerDetail;
  ownAvatarUrl?: string | null;
  adapter: ServersAdapter;
  unread?: ServerUnreadSnapshot;
  onDelete: (channel: ServerChannel) => void;
  onEdit: (channel: ServerChannel) => void;
  openChannel: (channelId: string) => void;
  reordered: () => void;
  voicePresenceAdapter?: VoicePresenceAdapter;
  voicePresence?: ReturnType<typeof useVoicePresence>;
  refreshSession?: RefreshSessionHandler;
  management?: boolean;
  selectedChannelId?: string;
  collapsible?: boolean;
  sidebar?: SidebarInteractions;
}) {
  const groupListId = useId();
  const [collapsedGroups, setCollapsedGroups] = useState(new Set<string>());
  const unreadChannels = new Set(unread?.unreadChannelIds ?? []);
  const ownPresence = useVoicePresence(
    server.id,
    server.channels
      .filter((channel) => channel.kind === 'voice')
      .map((channel) => channel.id),
    voicePresence ? undefined : voicePresenceAdapter,
    refreshSession,
  );
  const presence = voicePresence ?? ownPresence;
  const categories = server.categories ?? [];
  const groups = [{ id: null, name: 'General' }, ...categories];
  const ordering = useReorderNavigation(server, reordered, adapter);
  if (!server.channels.length && !categories.length) {
    return <p role="status">No hay canales disponibles.</p>;
  }
  return (
    <div className="server-channel-groups">
      {ordering.busy && (
        <p className="servers-hint" role="status" aria-live="polite">
          Guardando el nuevo orden…
        </p>
      )}
      {ordering.error && (
        <p className="servers-field-error" role="alert">
          {ordering.error}{' '}
          <button
            type="button"
            onClick={() => {
              ordering.clearError();
              reordered();
            }}
          >
            Actualizar canales
          </button>
        </p>
      )}
      {presence.pageCount > 1 && (
        <nav aria-label="Grupos de canales de voz">
          <button
            disabled={presence.page === 0}
            onClick={() => presence.setPage(presence.page - 1)}
          >
            Anteriores
          </button>
          <span>
            Grupo {presence.page + 1} de {presence.pageCount}
          </span>
          <button
            disabled={presence.page + 1 === presence.pageCount}
            onClick={() => presence.setPage(presence.page + 1)}
          >
            Siguientes
          </button>
        </nav>
      )}
      {groups.map((group) => {
        const groupKey = `${server.id}:${group.id ?? 'general'}`;
        const collapsed = collapsible && collapsedGroups.has(groupKey);
        const listId = `${groupListId}-${groupKey}`;
        return (
          <section
            key={group.id ?? 'general'}
            className={
              sidebar?.drag.dragged && sidebar.drag.over === group.id
                ? 'sidebar-channel-drop'
                : undefined
            }
            {...(sidebar
              ? sectionDropHandlers(
                  sidebar.drag,
                  group,
                  sidebar.enabled &&
                    Boolean(sidebar.drag.dragged) &&
                    !sidebar.drag.movingId,
                )
              : {})}
            onContextMenu={(event) => {
              if (sidebar?.enabled)
                sidebar.menu(event, {
                  categoryId: group.id,
                  categoryName: group.name,
                });
            }}
          >
            <h2>
              {collapsible ? (
                <button
                  type="button"
                  className="server-channel-group-toggle"
                  aria-expanded={!collapsed}
                  aria-controls={listId}
                  onKeyDown={(event) => {
                    if (sidebar?.enabled && menuKey(event))
                      sidebar.menu(event, {
                        categoryId: group.id,
                        categoryName: group.name,
                      });
                  }}
                  onClick={() =>
                    setCollapsedGroups((previous) => {
                      const next = new Set(previous);
                      if (next.has(groupKey)) next.delete(groupKey);
                      else next.add(groupKey);
                      return next;
                    })
                  }
                >
                  <span
                    className="server-channel-group-chevron"
                    aria-hidden="true"
                  >
                    ›
                  </span>
                  <span>{group.name}</span>
                </button>
              ) : (
                group.name
              )}
            </h2>
            <ul id={listId} hidden={collapsed}>
              {server.channels
                .filter(
                  (channel) =>
                    (channel.categoryId ?? null) === group.id &&
                    (channel.kind !== 'voice' ||
                      presence.visibleIds.includes(channel.id)),
                )
                .map((channel) => (
                  <ChannelEntry
                    disabled={disabled}
                    key={channel.id}
                    serverId={server.id}
                    ownAvatarUrl={ownAvatarUrl}
                    channel={channel}
                    categories={categories}
                    canManageChannels={
                      management && Boolean(server.canDeleteChannels)
                    }
                    selected={selectedChannelId === channel.id}
                    unread={unreadChannels.has(channel.id)}
                    hasMention={hasPendingChannelMention(unread, channel.id)}
                    openChannel={openChannel}
                    orderingBusy={ordering.busy}
                    move={(categoryId) =>
                      ordering.reorder({
                        resourceType: 'channel',
                        resourceId: channel.id,
                        categoryId,
                        position: server.channels.filter(
                          (item) => (item.categoryId ?? null) === categoryId,
                        ).length,
                      })
                    }
                    onDelete={onDelete}
                    onEdit={onEdit}
                    presence={presence}
                    voicePresenceAdapter={voicePresenceAdapter}
                    sidebar={sidebar}
                  />
                ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function ChannelEntry({
  disabled,
  serverId,
  ownAvatarUrl,
  channel,
  categories,
  canManageChannels,
  unread,
  hasMention = false,
  openChannel,
  orderingBusy,
  move,
  onDelete,
  onEdit,
  presence,
  voicePresenceAdapter,
  selected,
  sidebar,
}: {
  disabled?: boolean;
  serverId: string;
  ownAvatarUrl?: string | null;
  channel: ServerChannel;
  categories: ServerDetail['categories'];
  canManageChannels: boolean;
  unread: boolean;
  hasMention?: boolean;
  openChannel: (channelId: string) => void;
  orderingBusy: boolean;
  move: Move;
  onDelete: (channel: ServerChannel) => void;
  onEdit: (channel: ServerChannel) => void;
  presence: ReturnType<typeof useVoicePresence>;
  voicePresenceAdapter?: VoicePresenceAdapter;
  selected?: boolean;
  sidebar?: SidebarInteractions;
}) {
  const kindLabel = channel.kind === 'text' ? 'texto' : 'voz';
  const dragged = useRef(false);
  const menuItem = {
    channel,
    categoryId: channel.categoryId ?? null,
    categoryName:
      categories.find((category) => category.id === channel.categoryId)?.name ??
      'General',
    move,
  };
  const dragging = sidebar
    ? channelDragHandlers(
        channel,
        sidebar.drag,
        move,
        sidebar.enabled && !sidebar.drag.movingId && !orderingBusy,
      )
    : undefined;
  return (
    <li
      onDragStart={(event) => {
        if (
          !(event.target instanceof HTMLElement) ||
          !event.target.closest('.server-channel-button')
        ) {
          event.preventDefault();
          return;
        }
        dragging?.onDragStart(event);
        if (dragging && !event.defaultPrevented) dragged.current = true;
      }}
      onDragEnd={dragging?.onDragEnd}
      onContextMenu={(event) => {
        if (sidebar?.enabled) sidebar.menu(event, menuItem);
      }}
    >
      <button
        className="server-channel-button"
        draggable={sidebar?.enabled && !sidebar.drag.movingId && !orderingBusy}
        aria-current={selected ? 'page' : undefined}
        disabled={disabled}
        title={channel.name}
        onPointerMove={(event) => tiltCard(event, 3)}
        onPointerLeave={resetCard}
        onPointerCancel={resetCard}
        onPointerDown={(event) => {
          if (event.button === 0) dragged.current = false;
        }}
        onKeyDown={(event) => {
          if (sidebar?.enabled && menuKey(event)) sidebar.menu(event, menuItem);
        }}
        onClick={(event) => {
          if (dragged.current && event.detail > 0) {
            dragged.current = false;
            return;
          }
          openChannel(channel.id);
        }}
        aria-label={
          channel.kind === 'text'
            ? `Abrir canal ${channel.name}${
                hasMention
                  ? ', menciones pendientes'
                  : unread
                    ? ', sin leer'
                    : ''
              }`
            : `Abrir canal de voz ${channel.name}`
        }
      >
        <span className="server-channel-surface">
          <span className="server-channel-icon" aria-hidden="true">
            {channel.kind === 'text' ? (
              '#'
            ) : (
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M11 5 6 9H3v6h3l5 4V5Z" />
                <path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" />
              </svg>
            )}
          </span>
          <strong>{channel.name}</strong>
          <span aria-hidden="true">→</span>
        </span>
      </button>
      {channel.kind === 'text' && hasMention && (
        <span
          className="channel-mention-badge"
          aria-label="Menciones pendientes"
        >
          @
        </span>
      )}
      {channel.kind === 'text' && !hasMention && unread && (
        <span className="channel-unread-badge">Sin leer</span>
      )}
      {channel.kind === 'voice' && voicePresenceAdapter && (
        <VoicePresenceList
          serverId={serverId}
          channelId={channel.id}
          ownAvatarUrl={ownAvatarUrl}
          state={presence.channels[channel.id]}
        />
      )}
      {canManageChannels && (
        <label className="server-channel-placement">
          <span className="visually-hidden">Categoría de {channel.name}</span>
          <select
            aria-label={`Categoría de ${channel.name}`}
            value={channel.categoryId ?? ''}
            disabled={disabled || orderingBusy}
            onChange={(event) => void move(event.target.value || null)}
          >
            <option value="">General</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {canManageChannels && (
        <button
          className="server-channel-edit"
          aria-label={`Editar canal de ${kindLabel} ${channel.name}`}
          onClick={() => onEdit(channel)}
        >
          Editar
        </button>
      )}
      {canManageChannels && (
        <button
          className="server-channel-delete"
          aria-label={`Eliminar canal de ${kindLabel} ${channel.name}`}
          onClick={() => onDelete(channel)}
        >
          Eliminar
        </button>
      )}
    </li>
  );
}
