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
  type ChannelMessagesAdapter,
  type InvitationsAdapter,
  type ServerUnreadSnapshot,
  type UnreadAdapter,
} from '@discordia/shared';
import { ChannelConversation } from '../messages/ChannelConversation';
import { CreateChannelForm } from './CreateChannelForm';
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
      <UnreadFeedback {...unread} />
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
  invitationsAdapter?: InvitationsAdapter;
  back: () => void;
  openChannel: (channelId: string) => void;
  unreadAdapter?: UnreadAdapter;
}) {
  const state = useServerDetail(id, adapter);
  const unread = useServerUnreadSnapshots([id], unreadAdapter);
  const [creatingChannel, setCreatingChannel] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [deletingChannel, setDeletingChannel] = useState<ServerChannel | null>(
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
  }, [deletingChannel, state.data, state.loading, state.error]);
  return (
    <>
      <button className="servers-back" onClick={back}>
        ← Mis servidores
      </button>
      <ReadFeedback {...state} />
      <UnreadFeedback {...unread} />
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
          {invitationsAdapter && (
            <InvitationsPanel
              serverId={state.data.id}
              adapter={invitationsAdapter}
            />
          )}
          <ChannelGroups
            unread={unread.snapshots[id]}
            openChannel={openChannel}
            server={{
              ...state.data,
              channels: state.data.channels.filter(
                (channel) => !deletedIds.includes(channel.id),
              ),
            }}
            onDelete={(channel) => {
              setConfirmation('');
              setDeletingChannel(channel);
            }}
          />
          <p className="servers-hint">
            Las llamadas de voz estarán disponibles próximamente.
          </p>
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
  openChannel,
  back,
}: {
  serverId: string;
  channelId: string;
  serversAdapter: ServersAdapter;
  messagesAdapter: ChannelMessagesAdapter;
  unreadAdapter?: UnreadAdapter;
  openChannel: (channelId: string) => void;
  back: () => void;
}) {
  const state = useServerDetail(serverId, serversAdapter);
  const unread = useServerUnreadSnapshots([serverId], unreadAdapter);
  const channel = state.data?.channels.find(({ id }) => id === channelId);
  return (
    <>
      <ReadFeedback {...state} />
      {state.data && channel?.kind === 'text' && (
        <div className="conversation-layout">
          <aside className="channel-context" aria-label="Canales del servidor">
            <h2>{state.data.name}</h2>
            <p className="servers-eyebrow">CANALES DE TEXTO</p>
            <nav aria-label="Canales de texto">
              {state.data.channels
                .filter((item) => item.kind === 'text')
                .map((item) => (
                  <button
                    key={item.id}
                    aria-label={`Ir al canal ${item.name}`}
                    aria-current={item.id === channelId ? 'page' : undefined}
                    onClick={() => openChannel(item.id)}
                  >
                    <span aria-hidden="true">#</span>{' '}
                    <span className="channel-context-name">{item.name}</span>
                    {unread.snapshots[serverId]?.unreadChannelIds.includes(
                      item.id,
                    ) && (
                      <span
                        className="channel-context-unread"
                        aria-label="Sin leer"
                        title="Sin leer"
                      />
                    )}
                  </button>
                ))}
            </nav>
          </aside>
          <ChannelConversation
            serverName={state.data.name}
            serverId={serverId}
            channelName={channel.name}
            channelId={channelId}
            adapter={messagesAdapter}
            back={back}
          />
        </div>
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
}: {
  server: ServerDetail;
  unread?: ServerUnreadSnapshot;
  onDelete: (channel: ServerChannel) => void;
  openChannel: (channelId: string) => void;
}) {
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
                      aria-label={`Abrir canal ${channel.name}`}
                    >
                      <span aria-hidden="true">#</span>
                      <strong>{channel.name}</strong>
                      {unread?.unreadChannelIds.includes(channel.id) && (
                        <span className="channel-unread-badge">Sin leer</span>
                      )}
                      <span aria-hidden="true">→</span>
                    </button>
                  ) : (
                    <>
                      <span aria-hidden="true">◖◗</span>
                      <strong>{channel.name}</strong>
                    </>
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
}: {
  loading: boolean;
  error: string;
  retry: () => void;
}) {
  if (loading) {
    return (
      <p className="unread-feedback" role="status">
        Actualizando actividad sin leer…
      </p>
    );
  }
  if (!error) return null;
  return (
    <div className="unread-feedback unread-feedback-error" role="alert">
      <span>{error}</span>
      <button onClick={retry}>Reintentar indicadores</button>
    </div>
  );
}
