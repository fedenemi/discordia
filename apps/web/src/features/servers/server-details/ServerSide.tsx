// apps/web/src/features/servers/server-details/ServerSide.tsx

import {
  ServerChannel,
  ServerDetail,
  serverInitials,
  ServersAdapter,
} from '@discordia/shared';
import { Home } from 'lucide-react';
import { CreateChannelButton } from './CreateChannelButton';
import { DeleteChannelButton } from './DeleteChannelButton';
import { EditChannelButton } from './EditChannelButton';

type ServerTab = { type: 'home' } | { type: 'channel'; channelId: string };

interface ServerSideProps {
  server: ServerDetail;
  channels: ServerChannel[];
  activeTab: ServerTab;
  onTabChange: (tab: ServerTab) => void;
  back: () => void;
  adapter: ServersAdapter;
  onChannelCreated: (channel: ServerChannel) => void;
  onChannelUpdated?: (channel: ServerChannel) => void;
  onChannelDeleted: (channelId: string) => void;
  unreadChannelIds?: readonly string[];
}

export default function ServerSide({
  server,
  channels,
  activeTab,
  onTabChange,
  back,
  adapter,
  onChannelCreated,
  onChannelUpdated,
  onChannelDeleted,
  unreadChannelIds,
}: ServerSideProps) {
  return (
    <aside className="server-side">
      <button className="servers-back" onClick={back}>
        ← Mis servidores
      </button>

      <div className="server-side-header">
        <span className="server-side-icon" aria-hidden="true">
          {serverInitials(server.name)}
        </span>

        <div className="server-side-info">
          <span className="server-side-eyebrow">SERVIDOR</span>
          <h1>{server.name}</h1>
        </div>
      </div>

      <nav className="server-side-nav" aria-label="Navegación del servidor">
        <button
          type="button"
          className={
            activeTab.type === 'home'
              ? 'server-side-item is-active'
              : 'server-side-item'
          }
          onClick={() => onTabChange({ type: 'home' })}
        >
          <Home size={18} aria-hidden="true" />
          <span>Inicio</span>
        </button>

        <div className="server-side-section">
          <div className="server-side-section-header">
            <h3>Canales</h3>

            <CreateChannelButton
              serverId={server.id}
              adapter={adapter}
              created={(channel) => {
                onChannelCreated(channel);
                onTabChange({
                  type: 'channel',
                  channelId: channel.id,
                });
              }}
            />
          </div>

          <div className="server-channel-list">
            {channels.length === 0 ? (
              <p className="server-channel-empty">No hay canales todavía.</p>
            ) : (
              channels.map((channel) => {
                const isActive =
                  activeTab.type === 'channel' &&
                  activeTab.channelId === channel.id;
                const hasUnread =
                  unreadChannelIds?.includes(channel.id) ?? false;

                return (
                  <div
                    key={channel.id}
                    className={
                      isActive
                        ? 'server-channel-item is-active'
                        : 'server-channel-item'
                    }
                  >
                    <button
                      type="button"
                      className="server-channel-select"
                      onClick={() =>
                        onTabChange({
                          type: 'channel',
                          channelId: channel.id,
                        })
                      }
                    >
                      <span className="server-channel-hash">#</span>

                      <span className="server-channel-name">
                        {channel.name}
                      </span>
                    </button>

                    {hasUnread && (
                      <span className="channel-unread-badge">Sin leer</span>
                    )}

                    {server.canDeleteChannels && (
                      <EditChannelButton
                        serverId={server.id}
                        channel={channel}
                        adapter={adapter}
                        updated={(updatedChannel) => {
                          onChannelUpdated?.(updatedChannel);
                        }}
                      />
                    )}

                    {server.canDeleteChannels && (
                      <DeleteChannelButton
                        serverId={server.id}
                        channel={channel}
                        adapter={adapter}
                        deleted={() => onChannelDeleted(channel.id)}
                      />
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      </nav>
    </aside>
  );
}
