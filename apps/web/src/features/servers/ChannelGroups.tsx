import {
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

export function ChannelGroups({
  disabled,
  server,
  adapter,
  unread,
  openChannel,
  reordered,
  onDelete,
  onEdit,
  voicePresenceAdapter,
  refreshSession,
}: {
  disabled?: boolean;
  server: ServerDetail;
  adapter: ServersAdapter;
  unread?: ServerUnreadSnapshot;
  onDelete: (channel: ServerChannel) => void;
  onEdit: (channel: ServerChannel) => void;
  openChannel: (channelId: string) => void;
  reordered: () => void;
  voicePresenceAdapter?: VoicePresenceAdapter;
  refreshSession?: RefreshSessionHandler;
}) {
  const unreadChannels = new Set(unread?.unreadChannelIds ?? []);
  const presence = useVoicePresence(
    server.id,
    server.channels
      .filter((channel) => channel.kind === 'voice')
      .map((channel) => channel.id),
    voicePresenceAdapter,
    refreshSession,
  );
  const categories = server.categories ?? [];
  const groups = [{ id: null, name: 'General' }, ...categories];
  const channelCounts = new Map<string | null, number>();
  for (const channel of server.channels) {
    const categoryId = channel.categoryId ?? null;
    channelCounts.set(categoryId, (channelCounts.get(categoryId) ?? 0) + 1);
  }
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
          {ordering.error}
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
        const channels = server.channels.filter(
          (channel) =>
            (channel.categoryId ?? null) === group.id &&
            (channel.kind !== 'voice' ||
              presence.visibleIds.includes(channel.id)),
        );
        return (
          <section key={group.id ?? 'general'}>
            <div className="server-category-heading">
              <h2>{group.name}</h2>
              {server.canDeleteChannels && group.id !== null && (
                <div
                  className="server-order-actions"
                  role="group"
                  aria-label={`Orden de la categoría ${group.name}`}
                >
                  <button
                    type="button"
                    aria-label={`Mover categoría ${group.name} hacia arriba`}
                    disabled={disabled || ordering.busy || group.position === 0}
                    onClick={() =>
                      void ordering.reorder({
                        resourceType: 'category',
                        resourceId: group.id,
                        position: group.position - 1,
                      })
                    }
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    aria-label={`Mover categoría ${group.name} hacia abajo`}
                    disabled={
                      disabled ||
                      ordering.busy ||
                      group.position + 1 >= categories.length
                    }
                    onClick={() =>
                      void ordering.reorder({
                        resourceType: 'category',
                        resourceId: group.id,
                        position: group.position + 1,
                      })
                    }
                  >
                    ↓
                  </button>
                </div>
              )}
            </div>
            <ul>
              {channels.map((channel) => (
                <ChannelEntry
                  disabled={disabled}
                  key={channel.id}
                  channel={channel}
                  categories={categories}
                  canManageChannels={Boolean(server.canDeleteChannels)}
                  unread={unreadChannels.has(channel.id)}
                  openChannel={openChannel}
                  groupSize={channelCounts.get(group.id) ?? 0}
                  destinationSize={(categoryId) =>
                    channelCounts.get(categoryId) ?? 0
                  }
                  ordering={ordering}
                  onDelete={onDelete}
                  onEdit={onEdit}
                  presence={presence}
                  voicePresenceAdapter={voicePresenceAdapter}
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
  channel,
  categories,
  canManageChannels,
  unread,
  openChannel,
  groupSize,
  destinationSize,
  ordering,
  onDelete,
  onEdit,
  presence,
  voicePresenceAdapter,
}: {
  disabled?: boolean;
  channel: ServerChannel;
  categories: ServerDetail['categories'];
  canManageChannels: boolean;
  unread: boolean;
  openChannel: (channelId: string) => void;
  groupSize: number;
  destinationSize: (categoryId: string | null) => number;
  ordering: ReturnType<typeof useReorderNavigation>;
  onDelete: (channel: ServerChannel) => void;
  onEdit: (channel: ServerChannel) => void;
  presence: ReturnType<typeof useVoicePresence>;
  voicePresenceAdapter?: VoicePresenceAdapter;
}) {
  const kindLabel = channel.kind === 'text' ? 'texto' : 'voz';
  const controlsDisabled = disabled || ordering.busy;
  return (
    <li>
      <button
        className="server-channel-button"
        disabled={disabled}
        onClick={() => openChannel(channel.id)}
        aria-label={
          channel.kind === 'text'
            ? `Abrir canal ${channel.name}${unread ? ', sin leer' : ''}`
            : `Abrir canal de voz ${channel.name}`
        }
      >
        <span aria-hidden="true">{channel.kind === 'text' ? '#' : '◖◗'}</span>
        <strong>{channel.name}</strong>
        <span aria-hidden="true">→</span>
      </button>
      {channel.kind === 'text' && unread && (
        <span className="channel-unread-badge">Sin leer</span>
      )}
      {channel.kind === 'voice' && voicePresenceAdapter && (
        <VoicePresenceList
          state={presence.channels[channel.id]}
          retry={presence.retry}
        />
      )}
      {canManageChannels && (
        <div
          className="server-order-actions"
          role="group"
          aria-label={`Orden del canal ${channel.name}`}
        >
          <button
            type="button"
            aria-label={`Mover canal ${channel.name} hacia arriba`}
            disabled={controlsDisabled || channel.position === 0}
            onClick={() =>
              void ordering.reorder({
                resourceType: 'channel',
                resourceId: channel.id,
                categoryId: channel.categoryId ?? null,
                position: channel.position - 1,
              })
            }
          >
            ↑
          </button>
          <button
            type="button"
            aria-label={`Mover canal ${channel.name} hacia abajo`}
            disabled={controlsDisabled || channel.position + 1 >= groupSize}
            onClick={() =>
              void ordering.reorder({
                resourceType: 'channel',
                resourceId: channel.id,
                categoryId: channel.categoryId ?? null,
                position: channel.position + 1,
              })
            }
          >
            ↓
          </button>
        </div>
      )}
      {canManageChannels && (
        <label className="server-channel-placement">
          <span className="visually-hidden">Categoría de {channel.name}</span>
          <select
            aria-label={`Categoría de ${channel.name}`}
            value={channel.categoryId ?? ''}
            disabled={controlsDisabled}
            onChange={(event) => {
              const categoryId = event.target.value || null;
              if (categoryId === (channel.categoryId ?? null)) return;
              void ordering.reorder({
                resourceType: 'channel',
                resourceId: channel.id,
                categoryId,
                position: destinationSize(categoryId),
              });
            }}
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
