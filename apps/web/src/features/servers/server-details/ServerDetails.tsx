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
  activeChannelId,
  openChannel,
  goHome,
  invitationsAdapter,
  unreadAdapter,
}: AdapterProps & {
  id: string;
  back: () => void;
  /** Canal actualmente seleccionado, derivado de la URL. undefined = tab "home". */
  activeChannelId?: string;
  /** Navega a la URL de un canal puntual. No cambia estado local. */
  openChannel: (channelId: string) => void;
  /** Navega de vuelta a la URL del servidor sin canal (tab "home"). */
  goHome: () => void;
  invitationsAdapter?: InvitationsAdapter;
  unreadAdapter?: UnreadAdapter;
}) {
  const state = useServerDetail(id, adapter);
  const unread = useServerUnreadSnapshots([id], unreadAdapter);

  // const [creatingChannel, setCreatingChannel] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [deletingChannel, setDeletingChannel] = useState<ServerChannel | null>(
    null,
  );
  const [deletedIds, setDeletedIds] = useState<readonly string[]>([]);

  const channels =
    state.data?.channels.filter(
      (channel) => !deletedIds.includes(channel.id),
    ) ?? [];

  const tab: ServerTab = activeChannelId
    ? { type: 'channel', channelId: activeChannelId }
    : { type: 'home' };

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

  // Si el canal de la URL ya no existe (se borró, o cambiaron los
  // permisos), volvemos a "home" navegando -- no hay estado local que
  // corregir, la URL es la fuente de verdad.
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

  const selectChannel = (channelId: string) => {
    setConfirmation('');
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
          if (newTab.type === 'home') {
            goHome();
          } else {
            selectChannel(newTab.channelId);
          }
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
          // setCreatingChannel(true);
        }}
        adapter={adapter}
      />

      <main className="server-content">
        {confirmation && (
          <p className="servers-success" role="status">
            {confirmation}
          </p>
        )}

        {/* {creatingChannel && (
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
        )} */}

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

              if (activeChannelId === deletingChannel.id) {
                goHome();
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
              back={goHome}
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
      </main>
    </div>
  );
}
