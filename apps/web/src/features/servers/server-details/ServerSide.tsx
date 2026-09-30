import {
  ServerDetail,
  serverInitials,
  ServersAdapter,
} from '@discordia/shared';
import { Home, Plus, Trash2 } from 'lucide-react';
import { CreateChannelButton } from './CreateChannelButton';

type ServerTab = { type: 'home' } | { type: 'channel'; channelId: string };

interface ServerSideProps {
  server: ServerDetail;
  channels: {
    id: string;
    name: string;
  }[];
  activeTab: ServerTab;
  onTabChange: (tab: ServerTab) => void;
  onDeleteChannel: (channelId: string) => void;
  back: () => void;
  createChannel: () => void;
  adapter: ServersAdapter;
}

export default function ServerSide({
  server,
  channels,
  activeTab,
  onTabChange,
  onDeleteChannel,
  back,
  createChannel,
  adapter,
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
              created={(channel) =>
                onTabChange({ type: 'channel', channelId: channel.id })
              }
            />

            <button
              type="button"
              className="server-side-add"
              onClick={createChannel}
              aria-label="Crear canal"
              title="Crear canal"
            >
              <Plus size={16} aria-hidden="true" />
            </button>
          </div>

          <div className="server-channel-list">
            {channels.length === 0 ? (
              <p className="server-channel-empty">No hay canales todavía.</p>
            ) : (
              channels.map((channel) => {
                const isActive =
                  activeTab.type === 'channel' &&
                  activeTab.channelId === channel.id;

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

                    {server.canDeleteChannels && (
                      <button
                        type="button"
                        className="server-channel-delete"
                        onClick={() => onDeleteChannel(channel.id)}
                        aria-label={`Eliminar canal ${channel.name}`}
                        title={`Eliminar ${channel.name}`}
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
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
