// apps/web/src/features/servers/server-details/ServerDetails.tsx

import './server-details.css';
import {
  InvitationsAdapter,
  serverInitials,
  ServersAdapter,
  ChannelMessagesWithHistoryAdapter,
  UnreadAdapter,
  useServerDetail,
  useServerUnreadSnapshots,
  type RefreshSessionHandler,
  ServerChannel,
} from '@discordia/shared';
import { useEffect, useState } from 'react';
import { InvitationsPanel } from '../InvitationsPanel';
import ServerSide from './ServerSide';
import { ChannelConversation } from '../../messages/ChannelConversation';
import { VoiceChannel } from '../../voice/VoiceChannel';
import { ReadFeedback } from '../../notifications-inbox/UnreadFeedback';
import MarkAllRead from './MarkAllRead';
import { EditChannelForm } from '../EditChannelForm';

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
  activeChannelId,
  openChannel,
  goHome,
  refreshSession,
  invitationsAdapter,
  unreadAdapter,
}: AdapterProps & {
  id: string;
  back: () => void;
  activeChannelId?: string;
  openChannel: (channelId: string) => void;
  goHome: () => void;
  refreshSession: RefreshSessionHandler;
  invitationsAdapter?: InvitationsAdapter;
  unreadAdapter?: UnreadAdapter;
}) {
  const state = useServerDetail(id, adapter);
  const unread = useServerUnreadSnapshots([id], unreadAdapter);

  const [confirmation, setConfirmation] = useState('');
  const [deletedIds, setDeletedIds] = useState<readonly string[]>([]);

  const channels =
    state.data?.channels.filter(
      (channel) => !deletedIds.includes(channel.id),
    ) ?? [];
  const [editingChannel, setEditingChannel] = useState<ServerChannel | null>(
    null,
  );

  const tab: ServerTab = activeChannelId
    ? { type: 'channel', channelId: activeChannelId }
    : { type: 'home' };

  const selectedChannel =
    tab.type === 'channel'
      ? channels.find((channel) => channel.id === tab.channelId)
      : undefined;

  useEffect(() => {
    if (
      activeChannelId &&
      state.data &&
      !state.loading &&
      !state.error &&
      !channels.some((channel) => channel.id === activeChannelId)
    ) {
      goHome();
    }
  }, [
    activeChannelId,
    state.data,
    state.loading,
    state.error,
    channels,
    goHome,
  ]);

  if (!state.data) {
    return (
      <button className="servers-back" onClick={back}>
        ← Mis servidores
      </button>
    );
  }

  const server = state.data;

  return (
    <div className="server-layout">
      <ServerSide
        server={server}
        channels={channels}
        activeTab={tab}
        onTabChange={(newTab) => {
          setConfirmation('');
          if (newTab.type === 'home') {
            goHome();
          } else {
            openChannel(newTab.channelId);
          }
        }}
        back={back}
        adapter={adapter}
        unreadChannelIds={unread.snapshots[id]?.unreadChannelIds}
        onChannelCreated={(channel) => {
          setConfirmation(`Canal ${channel.name} creado.`);
          state.retry();
        }}
        onChannelDeleted={(channelId) => {
          setDeletedIds((ids) => [...ids, channelId]);
          setConfirmation('Canal retirado. Su historial se está borrando.');
          if (activeChannelId === channelId) {
            goHome();
          }
          state.retry();
        }}
        onChannelUpdated={(channel) => {
          setConfirmation('');
          setEditingChannel(channel);
        }}
      />

      <main className="server-content">
        {confirmation && (
          <p className="servers-success" role="status">
            {confirmation}
          </p>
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
            <MarkAllRead
              state={unread}
              available={Boolean(unreadAdapter?.markAll)}
            />
            <br />

            {invitationsAdapter && (
              <InvitationsPanel
                serverId={server.id}
                adapter={invitationsAdapter}
              />
            )}
          </section>
        )}

        {editingChannel && (
          <EditChannelForm
            key={editingChannel.id}
            serverId={state.data.id}
            channel={editingChannel}
            adapter={adapter}
            cancel={() => setEditingChannel(null)}
            updated={(channel) => {
              setEditingChannel(null);
              setConfirmation(`Canal ${channel.name} actualizado.`);
              state.retry();
            }}
          />
        )}

        {tab.type === 'channel' &&
          selectedChannel &&
          (selectedChannel.kind === 'text' ? (
            <>
              <ReadFeedback {...state} />
              <ChannelConversation
                serverName={server.name}
                serverId={server.id}
                channelName={selectedChannel.name}
                channelId={selectedChannel.id}
                adapter={messagesAdapter}
                unreadAdapter={unreadAdapter}
              />
            </>
          ) : (
            <VoiceChannel
              serverId={server.id}
              channelId={selectedChannel.id}
              serverName={server.name}
              channelName={selectedChannel.name}
              refreshSession={refreshSession}
              back={goHome}
            />
          ))}
      </main>
    </div>
  );
}
