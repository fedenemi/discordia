import {
  useMoveChannel,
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
  moved,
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
  moved: (channel: ServerChannel) => void;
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
  if (!server.channels.length && !categories.length) {
    return <p role="status">No hay canales disponibles.</p>;
  }
  return (
    <div className="server-channel-groups">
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
      {groups.map((group) => (
        <section key={group.id ?? 'general'}>
          <h2>{group.name}</h2>
          <ul>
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
                  channel={channel}
                  categories={categories}
                  canManageChannels={Boolean(server.canDeleteChannels)}
                  unread={unreadChannels.has(channel.id)}
                  adapter={adapter}
                  openChannel={openChannel}
                  moved={moved}
                  onDelete={onDelete}
                  onEdit={onEdit}
                  presence={presence}
                  voicePresenceAdapter={voicePresenceAdapter}
                />
              ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function ChannelEntry({
  disabled,
  serverId,
  channel,
  categories,
  canManageChannels,
  unread,
  adapter,
  openChannel,
  moved,
  onDelete,
  onEdit,
  presence,
  voicePresenceAdapter,
}: {
  disabled?: boolean;
  serverId: string;
  channel: ServerChannel;
  categories: ServerDetail['categories'];
  canManageChannels: boolean;
  unread: boolean;
  adapter: ServersAdapter;
  openChannel: (channelId: string) => void;
  moved: (channel: ServerChannel) => void;
  onDelete: (channel: ServerChannel) => void;
  onEdit: (channel: ServerChannel) => void;
  presence: ReturnType<typeof useVoicePresence>;
  voicePresenceAdapter?: VoicePresenceAdapter;
}) {
  const placement = useMoveChannel(serverId, channel, moved, adapter);
  const kindLabel = channel.kind === 'text' ? 'texto' : 'voz';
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
        <label className="server-channel-placement">
          <span className="visually-hidden">Categoría de {channel.name}</span>
          <select
            aria-label={`Categoría de ${channel.name}`}
            value={channel.categoryId ?? ''}
            disabled={placement.busy}
            onChange={(event) =>
              void placement.move(event.target.value || null)
            }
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
      {placement.error && (
        <p className="servers-field-error" role="alert">
          {placement.error}
        </p>
      )}
    </li>
  );
}
