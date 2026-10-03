import { useEffect, useState } from 'react';
import {
  useCreateServer,
  useServerList,
  useServerDetail,
  useServerUnreadSnapshots,
  serverInitials,
  type ServerDetail,
  type ServerChannel,
  type ServersAdapter,
  type ChannelMessagesWithHistoryAdapter,
  type InvitationsAdapter,
  type ServerUnreadSnapshot,
  type UnreadAdapter,
  type RefreshSessionHandler,
} from '@discordia/shared';
import { ChannelConversation } from '../messages/ChannelConversation';
import { VoiceChannel } from '../voice/VoiceChannel';
import { CreateChannelForm } from './CreateChannelForm';
import { EditChannelForm } from './EditChannelForm';
import { InvitationsPanel } from './InvitationsPanel';
import { DeleteChannelConfirmation } from './DeleteChannelConfirmation';

type AdapterProps = { adapter: ServersAdapter };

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

export function ServerList({
  adapter,
  create,
  open,
  unreadAdapter,
}: AdapterProps & {
  create: () => void;
  open: (id: string) => void;
  unreadAdapter?: UnreadAdapter;
}) {
  const state = useServerList(adapter);
  const unread = useServerUnreadSnapshots(
    state.data.map((server) => server.id),
    unreadAdapter,
  );
  return (
    <>
      <header className="servers-heading">
        <div>
          <p className="servers-eyebrow">TU COMUNIDAD</p>
          <h1>Mis servidores</h1>
          <p>Un lugar para encontrarte con tu gente.</p>
        </div>
        <button className="servers-primary" onClick={create}>
          ＋ Crear servidor
        </button>
      </header>
      <ReadFeedback {...state} />
      <MarkAllRead state={unread} available={Boolean(unreadAdapter?.markAll)} />
      <UnreadFeedback
        {...unread}
        active={Boolean(unreadAdapter && state.data.length)}
      />
      {state.data?.length === 0 && !state.loading && (
        <section className="servers-empty">
          <span className="servers-empty-icon" aria-hidden="true">
            ▦
          </span>
          <h2>Tu comunidad empieza acá</h2>
          <p>
            Todavía no tenés servidores. Creá el primero y dale un lugar a tus
            conversaciones.
          </p>
          <button className="servers-primary" onClick={create}>
            Crear mi primer servidor
          </button>
        </section>
      )}
      <div className="servers-grid">
        {state.data?.map((server) => (
          <ServerCard
            key={server.id}
            server={server}
            open={open}
            unread={unread.snapshots[server.id]}
          />
        ))}
      </div>
      {state.nextCursor && !state.loading && (
        <button
          className="servers-primary"
          disabled={state.loadingMore}
          onClick={() => void state.loadMore()}
        >
          {state.loadingMore ? 'Cargando…' : 'Cargar más servidores'}
        </button>
      )}
    </>
  );
}

export function CreateServer({
  adapter,
  cancel,
  created,
}: AdapterProps & {
  cancel: () => void;
  created: (server: ServerDetail) => void;
}) {
  const form = useCreateServer(created, adapter);
  return (
    <section className="server-form-card">
      <button className="servers-back" onClick={cancel} disabled={form.busy}>
        ← Mis servidores
      </button>
      <p className="servers-eyebrow">UN NUEVO ESPACIO</p>
      <h1>Crear servidor</h1>
      <p>Reuní a tu comunidad. Empezá con un canal de texto y uno de voz.</p>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void form.submit();
        }}
      >
        <ServerNameField form={form} />
        {form.error && (
          <p className="servers-error" role="alert">
            {form.error}
          </p>
        )}
        <div className="server-form-actions">
          <button type="button" onClick={cancel} disabled={form.busy}>
            Cancelar
          </button>
          <button
            type="submit"
            className="servers-primary"
            disabled={form.busy}
          >
            {form.busy ? 'Creando…' : 'Crear servidor'}
          </button>
        </div>
      </form>
    </section>
  );
}

export function ServerDetails({
  id,
  adapter,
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
  const [creatingChannel, setCreatingChannel] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [deletingChannel, setDeletingChannel] = useState<ServerChannel | null>(
    null,
  );
  const [editingChannel, setEditingChannel] = useState<ServerChannel | null>(
    null,
  );
  const [deletedIds, setDeletedIds] = useState<readonly string[]>([]);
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
    if (
      editingChannel &&
      state.data &&
      !state.loading &&
      !state.error &&
      (!state.data.canDeleteChannels ||
        !state.data.channels.some(
          (channel) => channel.id === editingChannel.id,
        ))
    ) {
      setEditingChannel(null);
      setConfirmation(
        state.data.canDeleteChannels
          ? 'El canal ya no aparece en este servidor.'
          : 'Tus permisos cambiaron. Ya no podés editar canales acá.',
      );
    }
  }, [deletingChannel, editingChannel, state.data, state.loading, state.error]);
  return (
    <>
      <button className="servers-back" onClick={back}>
        ← Mis servidores
      </button>
      <ReadFeedback {...state} />
      <MarkAllRead state={unread} available={Boolean(unreadAdapter?.markAll)} />
      <UnreadFeedback
        {...unread}
        active={Boolean(unreadAdapter && state.data)}
      />
      {state.data && (
        <section className="server-detail">
          <header className="servers-heading">
            <div>
              <p className="servers-eyebrow">TU SERVIDOR</p>
              <h1>{state.data.name}</h1>
              <p>Estos son los canales de tu comunidad.</p>
              {unread.snapshots[id]?.hasUnread && (
                <span className="server-unread-badge">Actividad sin leer</span>
              )}
            </div>
            <div className="server-detail-actions">
              <span className="server-icon-preview" aria-hidden="true">
                {serverInitials(state.data.name)}
              </span>
              <button
                className="servers-primary"
                onClick={() => {
                  setConfirmation('');
                  setCreatingChannel(true);
                }}
              >
                ＋ Crear canal
              </button>
            </div>
          </header>
          {confirmation && (
            <p className="servers-success" role="status">
              {confirmation}
            </p>
          )}
          {creatingChannel && (
            <CreateChannelForm
              serverId={state.data.id}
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
              serverId={state.data.id}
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
                state.retry();
              }}
            />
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
          {invitationsAdapter && (
            <InvitationsPanel
              serverId={state.data.id}
              adapter={invitationsAdapter}
            />
          )}
          <ChannelGroups
            server={{
              ...state.data,
              channels: state.data.channels.filter(
                (channel) => !deletedIds.includes(channel.id),
              ),
            }}
            openChannel={openChannel}
            unread={unread.snapshots[id]}
            onDelete={(channel) => {
              setConfirmation('');
              setDeletingChannel(channel);
            }}
            onEdit={(channel) => {
              setConfirmation('');
              setEditingChannel(channel);
            }}
          />
        </section>
      )}
    </>
  );
}

export function ChannelRoute({
  serverId,
  channelId,
  serversAdapter,
  messagesAdapter,
  unreadAdapter,
  refreshSession,
  back,
}: {
  serverId: string;
  channelId: string;
  serversAdapter: ServersAdapter;
  messagesAdapter: ChannelMessagesWithHistoryAdapter;
  unreadAdapter?: UnreadAdapter;
  refreshSession: RefreshSessionHandler;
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
      {state.data && channel?.kind === 'voice' && (
        <VoiceChannel
          serverId={serverId}
          channelId={channelId}
          serverName={state.data.name}
          channelName={channel.name}
          refreshSession={refreshSession}
          back={back}
        />
      )}
    </>
  );
}

function ServerCard({
  server,
  open,
  unread,
}: {
  server: ServerDetail | { id: string; name: string };
  open: (id: string) => void;
  unread?: ServerUnreadSnapshot;
}) {
  return (
    <article className="server-card">
      <div className="server-cover" aria-hidden="true">
        <span>{serverInitials(server.name)}</span>
      </div>
      <div className="server-card-body">
        <h2>{server.name}</h2>
        {unread?.hasUnread && (
          <span className="server-unread-badge">Actividad sin leer</span>
        )}
        <p>Tu espacio de texto y voz</p>
        <button
          onClick={() => open(server.id)}
          aria-label={`Abrir ${server.name}`}
        >
          Abrir servidor <span aria-hidden="true">→</span>
        </button>
      </div>
    </article>
  );
}

function ServerNameField({
  form,
}: {
  form: ReturnType<typeof useCreateServer>;
}) {
  return (
    <>
      {' '}
      <div className="server-icon-preview" aria-hidden="true">
        {serverInitials(form.name) || 'DS'}
      </div>
      <p className="servers-hint">
        Ícono de ejemplo. Por ahora se usan las iniciales del nombre.
      </p>
      <label htmlFor="server-name">Nombre del servidor</label>
      <input
        id="server-name"
        autoFocus
        autoComplete="off"
        placeholder="Por ejemplo, La Taberna de Rol"
        value={form.name}
        disabled={form.busy}
        aria-invalid={Boolean(form.nameError)}
        aria-describedby="server-name-hint server-name-error"
        onChange={(event) => form.setName(event.target.value)}
      />
      <p id="server-name-hint" className="servers-hint">
        Hasta 100 caracteres.
      </p>
      <p id="server-name-error" className="servers-field-error" role="alert">
        {form.nameError}
      </p>{' '}
    </>
  );
}

function ChannelGroups({
  server,
  unread,
  openChannel,
  onDelete,
  onEdit,
}: {
  server: ServerDetail;
  unread?: ServerUnreadSnapshot;
  onDelete: (channel: ServerChannel) => void;
  onEdit: (channel: ServerChannel) => void;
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
                    <button
                      className="server-channel-button"
                      onClick={() => openChannel(channel.id)}
                      aria-label={`Abrir canal de voz ${channel.name}`}
                    >
                      <span aria-hidden="true">◖◗</span>
                      <strong>{channel.name}</strong>
                      <span aria-hidden="true">→</span>
                    </button>
                  )}
                  {kind === 'text' && unreadChannels.has(channel.id) && (
                    <span className="channel-unread-badge">Sin leer</span>
                  )}
                  {server.canDeleteChannels && (
                    <button
                      className="server-channel-edit"
                      aria-label={`Editar canal de ${kind === 'text' ? 'texto' : 'voz'} ${channel.name}`}
                      onClick={() => onEdit(channel)}
                    >
                      Editar
                    </button>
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
