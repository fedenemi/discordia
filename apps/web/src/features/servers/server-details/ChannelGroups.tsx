// apps/web/src/features/servers/server-details/ChannelGroups.tsx

import './server-details.css';
import {
  ServerChannel,
  ServerDetail,
  ServerUnreadSnapshot,
} from '@discordia/shared';

export default function ChannelGroups({
  server,
  unread,
  openChannel,
  onDelete,
}: {
  server: ServerDetail;
  unread?: ServerUnreadSnapshot;
  onDelete: (channel: ServerChannel) => void;
  openChannel: (channelId: string) => void;
}) {
  const unreadChannels = new Set(unread?.unreadChannelIds ?? []);
  return (
    <div className="server-channel-groups">
      {(['text', 'voice'] as const).map((kind) => (
        <section key={kind}>
          <h2>{kind === 'text' ? 'Canales de texto' : 'Canales de voz'}</h2>
          <ul>
            {server.channels
              .filter((channel) => channel.kind === kind)
              .map((channel) => (
                <li key={channel.id}>
                  {kind === 'text' ? (
                    <button
                      className="server-channel-button"
                      onClick={() => openChannel(channel.id)}
                      aria-label={`Abrir canal ${channel.name}${unreadChannels.has(channel.id) ? ', sin leer' : ''}`}
                    >
                      <span aria-hidden="true">#</span>
                      <strong>{channel.name}</strong>
                      <span aria-hidden="true">→</span>
                    </button>
                  ) : (
                    <>
                      <span aria-hidden="true">◖◗</span>
                      <strong>{channel.name}</strong>
                    </>
                  )}
                  {kind === 'text' && unreadChannels.has(channel.id) && (
                    <span className="channel-unread-badge">Sin leer</span>
                  )}
                  {server.canDeleteChannels && (
                    <button
                      className="server-channel-delete"
                      aria-label={`Eliminar canal de ${kind === 'text' ? 'texto' : 'voz'} ${channel.name}`}
                      onClick={() => onDelete(channel)}
                    >
                      Eliminar
                    </button>
                  )}
                </li>
              ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
