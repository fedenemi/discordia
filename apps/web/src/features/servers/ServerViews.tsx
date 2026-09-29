// apps/web/src/features/servers/ServerViews.tsx

import {
  useServerDetail,
  useServerUnreadSnapshots,
  type ServersAdapter,
  type ChannelMessagesWithHistoryAdapter,
  type UnreadAdapter,
} from '@discordia/shared';
import { ChannelConversation } from '../messages/ChannelConversation';

function ReadFeedback({
  loading,
  error,
  retry,
}: {
  loading: boolean;
  error: string;
  retry: () => void;
}) {
  return (
    <>
      {loading && (
        <p role="status" className="servers-feedback">
          Cargando servidores y canales…
        </p>
      )}
      {error && (
        <div className="servers-error" role="alert">
          <p>{error}</p>
          <button onClick={retry}>Reintentar</button>
        </div>
      )}
    </>
  );
}

function MarkAllRead({
  state,
  available,
}: {
  state: ReturnType<typeof useServerUnreadSnapshots>;
  available: boolean;
}) {
  if (!available) return null;
  return (
    <div className="servers-mark-all">
      <button
        type="button"
        className="servers-primary"
        disabled={state.markingAll}
        onClick={() => void state.markAll()}
      >
        {state.markingAll ? 'Marcando…' : 'Marcar todo como leído'}
      </button>
      {state.markAllError && (
        <p role="alert" className="servers-error">
          No pudimos terminar de marcar todo. {state.markAllError} Podés
          reintentar.
        </p>
      )}
    </div>
  );
}

export function ChannelRoute({
  serverId,
  channelId,
  serversAdapter,
  messagesAdapter,
  unreadAdapter,
  back,
}: {
  serverId: string;
  channelId: string;
  serversAdapter: ServersAdapter;
  messagesAdapter: ChannelMessagesWithHistoryAdapter;
  unreadAdapter?: UnreadAdapter;
  back: () => void;
}) {
  const state = useServerDetail(serverId, serversAdapter);
  const channel = state.data?.channels.find(({ id }) => id === channelId);
  return (
    <>
      <ReadFeedback {...state} />
      {state.data && channel?.kind === 'text' && (
        <ChannelConversation
          serverName={state.data.name}
          serverId={serverId}
          channelName={channel.name}
          channelId={channelId}
          adapter={messagesAdapter}
          unreadAdapter={unreadAdapter}
          back={back}
        />
      )}
      {state.data && !channel && (
        <div className="servers-error" role="alert">
          <p>Este canal no está disponible.</p>
          <button onClick={back}>Volver al servidor</button>
        </div>
      )}
      {channel?.kind === 'voice' && (
        <div className="servers-error" role="alert">
          <p>Las llamadas de voz estarán disponibles próximamente.</p>
          <button onClick={back}>Volver al servidor</button>
        </div>
      )}
    </>
  );
}

function UnreadFeedback({
  loading,
  error,
  retry,
  active,
}: {
  loading: boolean;
  error: string;
  retry: () => void;
  active: boolean;
}) {
  if (!active) return null;
  return (
    <div className={`unread-feedback${error ? ' unread-feedback-error' : ''}`}>
      {loading && <span role="status">Actualizando actividad sin leer…</span>}
      {error && <span role="alert">{error}</span>}
      <button onClick={retry} disabled={loading}>
        {error ? 'Reintentar indicadores' : 'Actualizar indicadores'}
      </button>
    </div>
  );
}
