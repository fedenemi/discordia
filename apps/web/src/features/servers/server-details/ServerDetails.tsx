// apps/web/src/features/servers/server-details/ServerDetails.tsx

import './server-details.css';
import {
  ChannelMessagesWithHistoryAdapter,
  InvitationsAdapter,
  ServerChannel,
  serverInitials,
  ServersAdapter,
  UnreadAdapter,
  useServerDetail,
  useServerUnreadSnapshots,
} from '@discordia/shared';
import { Home, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CreateChannelForm } from './CreateChannelForm';
import { DeleteChannelConfirmation } from './DeleteChannelConfirmation';
import { InvitationsPanel } from '../InvitationsPanel';
import ChannelGroups from './ChannelGroups';
import ServerSide from './ServerSide';
import { ChannelConversation } from '../../messages/ChannelConversation';

type AdapterProps = {
  adapter: ServersAdapter;
  messagesAdapter: ChannelMessagesWithHistoryAdapter;
};

type ServerTab = { type: 'home' } | { type: 'channel'; channelId: string };

export function ServerDetails({
  id,
  adapter,
  messagesAdapter,
  back,
  openChannel,
  invitationsAdapter,
  unreadAdapter,
}: AdapterProps & {
  id: string;
  back: () => void;
  openChannel: (channelId: string) => void;
  invitationsAdapter?: InvitationsAdapter;
  unreadAdapter?: UnreadAdapter;
}) {
  const state = useServerDetail(id, adapter);
  const unread = useServerUnreadSnapshots([id], unreadAdapter);

  const [tab, setTab] = useState<ServerTab>({ type: 'home' });
  const [creatingChannel, setCreatingChannel] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [deletingChannel, setDeletingChannel] = useState<ServerChannel | null>(
    null,
  );
  const [deletedIds, setDeletedIds] = useState<readonly string[]>([]);

  const channels =
    state.data?.channels.filter(
      (channel) => !deletedIds.includes(channel.id),
    ) ?? [];

  const selectedChannel =
    tab.type === 'channel'
      ? channels.find((channel) => channel.id === tab.channelId)
      : undefined;

  useEffect(() => {
    if (
      deletingChannel &&
      state.data &&
      !state.loading &&
      !state.error &&
      (!state.data.canDeleteChannels ||
        !state.data.channels.some(
          (channel) => channel.id === deletingChannel.id,
        ))
    ) {
      setDeletingChannel(null);
      setConfirmation(
        state.data.canDeleteChannels
          ? 'El canal ya no aparece en este servidor.'
          : 'Tus permisos cambiaron. Ya no podés eliminar canales acá.',
      );
    }
  }, [deletingChannel, state.data, state.loading, state.error]);

  useEffect(() => {
    if (
      tab.type === 'channel' &&
      !channels.some((channel) => channel.id === tab.channelId)
    ) {
      setTab({ type: 'home' });
    }
  }, [tab, channels]);

  if (!state.data) {
    return (
      <button className="servers-back" onClick={back}>
        ← Mis servidores
      </button>
    );
  }

  const server = state.data;

  const selectChannel = (channelId: string) => {
    setConfirmation('');
    setTab({ type: 'channel', channelId });
    openChannel(channelId);
  };

  return (
    <div className="server-layout">
      <ServerSide
        server={server}
        channels={channels}
        activeTab={tab}
        onTabChange={(newTab) => {
          setConfirmation('');
          setTab(newTab);
        }}
        onDeleteChannel={(channelId) => {
          const channel = channels.find((c) => c.id === channelId);
          if (channel) {
            setConfirmation('');
            setDeletingChannel(channel);
          }
        }}
        back={back}
        createChannel={() => {
          setConfirmation('');
          setCreatingChannel(true);
        }}
      />

      <main className="server-content">
        {confirmation && (
          <p className="servers-success" role="status">
            {confirmation}
          </p>
        )}

        {creatingChannel && (
          <CreateChannelForm
            serverId={server.id}
            adapter={adapter}
            cancel={() => setCreatingChannel(false)}
            created={(channel) => {
              setCreatingChannel(false);
              setConfirmation(`Canal ${channel.name} creado.`);
              state.retry();
            }}
          />
        )}

        {deletingChannel && (
          <DeleteChannelConfirmation
            key={deletingChannel.id}
            serverId={server.id}
            channel={deletingChannel}
            adapter={adapter}
            cancel={() => setDeletingChannel(null)}
            refresh={state.retry}
            deleted={() => {
              setDeletedIds((ids) => [...ids, deletingChannel.id]);
              setDeletingChannel(null);
              setConfirmation(
                `Canal ${deletingChannel.name} retirado. Su historial se está borrando.`,
              );

              if (
                tab.type === 'channel' &&
                tab.channelId === deletingChannel.id
              ) {
                setTab({ type: 'home' });
              }

              state.retry();
            }}
          />
        )}

        {tab.type === 'home' && (
          <section className="server-home">
            <header className="server-content-header">
              <div>
                <p className="servers-eyebrow">TU SERVIDOR</p>
                <h2>{server.name}</h2>
                <p>Estos son los canales de tu comunidad.</p>
              </div>

              <span className="server-icon-preview" aria-hidden="true">
                {serverInitials(server.name)}
              </span>
            </header>

            {invitationsAdapter && (
              <InvitationsPanel
                serverId={server.id}
                adapter={invitationsAdapter}
              />
            )}

            <p className="servers-hint">
              Las llamadas de voz estarán disponibles próximamente.
            </p>
          </section>
        )}
        {tab.type === 'channel' &&
          selectedChannel &&
          (selectedChannel.kind === 'text' ? (
            <ChannelConversation
              serverName={state.data.name}
              serverId={state.data.id}
              channelName={selectedChannel.name}
              channelId={selectedChannel.id}
              adapter={messagesAdapter}
              unreadAdapter={unreadAdapter}
              back={() => setTab({ type: 'home' })}
            />
          ) : (
            <section className="server-channel-content">
              <header className="server-channel-header">
                <div>
                  <p className="servers-eyebrow">CANAL DE VOZ</p>
                  <h1>{selectedChannel.name}</h1>
                </div>
              </header>

              <div className="server-channel-chat-placeholder">
                <p>Los canales de voz todavía no están implementados.</p>
              </div>
            </section>
          ))}

        {/* {tab.type === 'channel' && selectedChannel && (
          <section className="server-channel-content">
            <header className="server-channel-header">
              <div>
                <span className="server-channel-title-icon">#</span>
                <h2>{selectedChannel.name}</h2>
              </div>

              {server.canDeleteChannels && (
                <button
                  type="button"
                  className="server-channel-header-delete"
                  onClick={() => {
                    setConfirmation('');
                    setDeletingChannel(selectedChannel);
                  }}
                  aria-label={`Eliminar canal ${selectedChannel.name}`}
                  title={`Eliminar ${selectedChannel.name}`}
                >
                  <Trash2 size={18} aria-hidden="true" />
                </button>
              )}
            </header>
            <div className="server-channel-chat-placeholder">
              <p>
                Chat de <strong>#{selectedChannel.name}</strong>
              </p>
            </div>
          </section>
        )} */}
      </main>
    </div>
  );
}
