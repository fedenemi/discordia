import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  validateServerIcon,
  useCreateCategory,
  useCreateServer,
  useMoveChannel,
  useServerList,
  useServerDetail,
  useServerUnreadSnapshots,
  useVoicePresence,
  type VoicePresenceAdapter,
  serverInitials,
  type ServerIconUpload,
  type ServerDetail,
  type ServerChannel,
  type ServerSummary,
  type ServersAdapter,
  type RoleMembersAdapter,
  type RolesAdapter,
  type MemberRolesAdapter,
  type ProfileNamesReader,
  type ModerationAdapter,
  type ChannelMessagesWithHistoryAdapter,
  type InvitationsAdapter,
  type ServerUnreadSnapshot,
  type UnreadAdapter,
  type RefreshSessionHandler,
  type OwnershipTransfersAdapter,
} from '@discordia/shared';
import { ChannelConversation } from '../messages/ChannelConversation';
import { VoiceChannel } from '../voice/VoiceChannel';
import { CreateChannelForm } from './CreateChannelForm';
import { EditChannelForm } from './EditChannelForm';
import { InvitationsPanel } from './InvitationsPanel';
import { DeleteChannelConfirmation } from './DeleteChannelConfirmation';
import { VoicePresenceList } from './VoicePresenceList';
import { DefaultRolePanel } from './DefaultRolePanel';
import { RolesPanel } from './RolesPanel';
import { MemberRolesEntry } from './MemberRolesEntry';
import { ModerationPanel } from './ModerationPanel';
import { OwnershipTransferPanel } from './OwnershipTransferPanel';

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
  const [previewUrl, setPreviewUrl] = useState<string>();
  useEffect(() => {
    if (!form.icon || form.icon.kind !== 'web') {
      setPreviewUrl(undefined);
      return;
    }
    const url = URL.createObjectURL(form.icon.data);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [form.icon]);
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
        <ServerNameField form={form} previewUrl={previewUrl} />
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
            {form.busy
              ? 'Creando…'
              : form.uncertain
                ? 'Reintentar creación'
                : 'Crear servidor'}
          </button>
        </div>
      </form>
    </section>
  );
}

export function ServerDetails({
  id,
  adapter,
  rolesAdapter,
  roleMemberNamesReader,
  memberRolesAdapter,
  profileNamesReader,
  moderationAdapter,
  back,
  openChannel,
  invitationsAdapter,
  unreadAdapter,
  voicePresenceAdapter,
  refreshSession,
  ownershipTransfersAdapter,
}: AdapterProps & {
  id: string;
  rolesAdapter: RolesAdapter & RoleMembersAdapter;
  roleMemberNamesReader?: ProfileNamesReader;
  memberRolesAdapter?: RolesAdapter & MemberRolesAdapter;
  profileNamesReader?: ProfileNamesReader;
  moderationAdapter?: ModerationAdapter;
  back: () => void;
  openChannel: (channelId: string) => void;
  invitationsAdapter?: InvitationsAdapter;
  unreadAdapter?: UnreadAdapter;
  voicePresenceAdapter?: VoicePresenceAdapter;
  refreshSession?: RefreshSessionHandler;
  ownershipTransfersAdapter?: OwnershipTransfersAdapter;
}) {
  const state = useServerDetail(id, adapter);
  const unread = useServerUnreadSnapshots([id], unreadAdapter);
  const [creatingChannel, setCreatingChannel] = useState(false);
  const [creatingCategory, setCreatingCategory] = useState(false);
  const [showDefaultRole, setShowDefaultRole] = useState(false);
  const [showOwnershipTransfer, setShowOwnershipTransfer] = useState(false);
  const ownershipEntry = useRef<HTMLButtonElement>(null);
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
                <ServerIconImage
                  key={state.data.iconUrl ?? state.data.name}
                  src={state.data.iconUrl}
                  name={state.data.name}
                />
              </span>
              <RolesPanel
                serverId={state.data.id}
                adapter={rolesAdapter}
                namesReader={roleMemberNamesReader}
              />
              <MemberRolesEntry
                serverId={state.data.id}
                adapter={memberRolesAdapter}
                profileNamesReader={profileNamesReader}
              />
              {ownershipTransfersAdapter &&
                memberRolesAdapter &&
                profileNamesReader && (
                  <button
                    ref={ownershipEntry}
                    type="button"
                    onClick={() => setShowOwnershipTransfer(true)}
                  >
                    Transferir propiedad
                  </button>
                )}
              <button
                className="servers-primary"
                onClick={() => {
                  setConfirmation('');
                  setCreatingCategory(false);
                  setCreatingChannel(true);
                }}
              >
                ＋ Crear canal
              </button>
              {state.data.canDeleteChannels && (
                <button
                  className="servers-primary"
                  onClick={() => {
                    setConfirmation('');
                    setCreatingChannel(false);
                    setCreatingCategory(true);
                  }}
                >
                  ＋ Crear categoría
                </button>
              )}
              <button type="button" onClick={() => setShowDefaultRole(true)}>
                Rol predeterminado
              </button>
              <div className="ownership-transfer__owner">
                Propietario actual: <span>{state.data.ownerMembershipId}</span>
              </div>
            </div>
          </header>
          {showOwnershipTransfer &&
            ownershipTransfersAdapter &&
            memberRolesAdapter &&
            profileNamesReader && (
              <OwnershipTransferPanel
                serverId={state.data.id}
                ownerMembershipId={state.data.ownerMembershipId}
                adapter={ownershipTransfersAdapter}
                membersAdapter={memberRolesAdapter}
                profileNamesReader={profileNamesReader}
                refreshServer={async () => state.retry()}
                onClose={() => {
                  setShowOwnershipTransfer(false);
                  queueMicrotask(() => ownershipEntry.current?.focus());
                }}
              />
            )}
          {moderationAdapter && (
            <ModerationPanel
              serverId={state.data.id}
              adapter={moderationAdapter}
              enabled={state.data.canBanMembers === true && !state.error}
              refreshNavigation={state.retry}
            />
          )}
          {showDefaultRole && (
            <div className="default-role-panel-host">
              <button type="button" onClick={() => setShowDefaultRole(false)}>
                Cerrar rol predeterminado
              </button>
              <DefaultRolePanel
                serverId={state.data.id}
                adapter={rolesAdapter}
              />
            </div>
          )}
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
          {creatingCategory && (
            <CreateCategoryForm
              serverId={state.data.id}
              adapter={adapter}
              cancel={() => setCreatingCategory(false)}
              created={(category) => {
                setCreatingCategory(false);
                setConfirmation(`Categoría ${category.name} creada.`);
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
            voicePresenceAdapter={
              state.error ? undefined : voicePresenceAdapter
            }
            refreshSession={refreshSession}
            server={{
              ...state.data,
              channels: state.data.channels.filter(
                (channel) => !deletedIds.includes(channel.id),
              ),
            }}
            adapter={adapter}
            openChannel={openChannel}
            unread={unread.snapshots[id]}
            moved={(channel) => {
              setConfirmation(`Canal ${channel.name} movido.`);
              state.retry();
            }}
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
          canManageMessages={state.data.canManageMessages === true}
          refreshNavigation={state.retry}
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
  server: ServerSummary;
  open: (id: string) => void;
  unread?: ServerUnreadSnapshot;
}) {
  return (
    <article className="server-card">
      <div className="server-cover" aria-hidden="true">
        <ServerIconImage
          key={server.iconUrl ?? server.name}
          src={server.iconUrl}
          name={server.name}
          inCover
        />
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
  previewUrl,
}: {
  form: ReturnType<typeof useCreateServer>;
  previewUrl?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  function selectIcon(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    const icon: ServerIconUpload = {
      kind: 'web',
      data: file,
      fileName: file.name || 'server-icon',
      mimeType: file.type,
      size: file.size,
    };
    const validationError = validateServerIcon(icon);
    if (validationError) {
      form.rejectIconSelection(validationError);
      return;
    }
    form.setIcon(icon);
  }

  return (
    <>
      {' '}
      <div className="server-icon-preview" aria-hidden="true">
        <ServerIconImage
          key={previewUrl ?? form.name}
          src={previewUrl}
          name={form.name}
        />
      </div>
      <input
        id="server-icon-file"
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="server-icon-file-input"
        onChange={selectIcon}
        disabled={form.busy || form.uncertain}
      />
      <label className="server-icon-file-label" htmlFor="server-icon-file">
        Imagen del servidor
      </label>
      <div className="server-icon-actions">
        <button
          type="button"
          onClick={() => input.current?.click()}
          disabled={form.busy || form.uncertain}
        >
          Elegir imagen
        </button>
        {(form.icon || form.iconError) && (
          <button
            type="button"
            onClick={() => {
              form.setIcon(undefined);
            }}
            disabled={form.busy || form.uncertain}
          >
            {form.icon ? 'Quitar imagen' : 'Descartar selección'}
          </button>
        )}
      </div>
      <p className="servers-hint">Opcional. JPEG, PNG o WebP; hasta 5 MiB.</p>
      {form.iconError && (
        <p className="server-icon-error" role="alert">
          {form.iconError}
        </p>
      )}
      <label htmlFor="server-name">Nombre del servidor</label>
      <input
        id="server-name"
        autoFocus
        autoComplete="off"
        placeholder="Por ejemplo, La Taberna de Rol"
        value={form.name}
        disabled={form.busy || form.uncertain}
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

function ServerIconImage({
  src,
  name,
  inCover = false,
}: {
  src?: string | null;
  name: string;
  inCover?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  return src && !failed ? (
    <img
      src={src}
      alt=""
      onError={() => setFailed(true)}
      className={
        inCover
          ? 'server-icon-image server-icon-image-cover'
          : 'server-icon-image'
      }
    />
  ) : (
    <span
      className={
        inCover
          ? 'server-icon-fallback server-icon-fallback-cover'
          : 'server-icon-fallback'
      }
    >
      {serverInitials(name) || 'DS'}
    </span>
  );
}

function CategoryNameField({
  form,
}: {
  form: ReturnType<typeof useCreateCategory>;
}) {
  return (
    <>
      <label htmlFor="category-name">Nombre de la categoría</label>
      <input
        id="category-name"
        autoFocus
        autoComplete="off"
        value={form.name}
        disabled={form.busy}
        aria-invalid={Boolean(form.nameError)}
        aria-describedby="category-name-hint category-name-error"
        onChange={(event) => form.setName(event.target.value)}
      />
      <p id="category-name-hint" className="servers-hint">
        Hasta 100 caracteres.
      </p>
      <p id="category-name-error" className="servers-field-error" role="alert">
        {form.nameError}
      </p>
    </>
  );
}

type CreateCategoryFormProps = {
  serverId: string;
  adapter: ServersAdapter;
  cancel: () => void;
  created: (category: ServerDetail['categories'][number]) => void;
};

function CreateCategoryForm({
  serverId,
  adapter,
  cancel,
  created,
}: CreateCategoryFormProps) {
  const form = useCreateCategory(serverId, created, adapter);
  return (
    <section
      className="channel-form-card"
      aria-labelledby="create-category-title"
    >
      <div>
        <p className="servers-eyebrow">NUEVA CATEGORÍA</p>
        <h2 id="create-category-title">Crear una categoría</h2>
        <p>Usala para agrupar canales relacionados dentro del servidor.</p>
      </div>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void form.submit();
        }}
      >
        <CategoryNameField form={form} />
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
            {form.busy ? 'Creando categoría…' : 'Crear categoría'}
          </button>
        </div>
      </form>
    </section>
  );
}

function ChannelGroups({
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

function UnreadFeedback({
  loading,
  error,
  retry,
  active,
  health,
}: {
  loading: boolean;
  error: string;
  retry: () => void;
  active: boolean;
  health: ReturnType<typeof useServerUnreadSnapshots>['health'];
}) {
  if (!active) return null;
  return (
    <div className={`unread-feedback${error ? ' unread-feedback-error' : ''}`}>
      {loading && <span role="status">Actualizando actividad sin leer…</span>}
      {health === 'stale' && (
        <span role="status">
          La actividad sin leer está desactualizada. Los indicadores pueden
          tardar en actualizarse.
        </span>
      )}
      {health === 'recovering' && (
        <span role="status">Recuperando la actividad sin leer…</span>
      )}
      {error && <span role="alert">{error}</span>}
      <button onClick={retry} disabled={loading}>
        {error ? 'Reintentar indicadores' : 'Actualizar indicadores'}
      </button>
    </div>
  );
}
