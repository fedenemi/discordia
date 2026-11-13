import { NotificationMutes } from './NotificationMutes';
import { ForbiddenWordsPanel } from './ForbiddenWordsPanel';
import { ChannelPermissionsPanel } from './ChannelPermissionsPanel';
import { ActionToast } from '../../components/ui/ActionToast';
import { ServerMetricsPanel } from './ServerMetricsPanel';
import { OwnServerRoles } from './OwnServerRoles';
import { MessageSearchEntry } from '../messages/MessageSearch';
import { ServerChannelContent } from './ServerChannelContent';
import { LeaveServer } from './LeaveServer';
import { ServerManagement, type ManagementSection } from './ServerManagement';
import { CustomEmojisPanel } from './CustomEmojisPanel';
import { ServerDeletionAction } from './ServerDeletion';
import { ServerSettingsPanel } from './ServerSettingsPanel';
import { ServerBanner } from './ServerBanner';
import { ServerNavigationPanel } from './ServerNavigationPanel';
import { ServerInitials } from './ServerInitials';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  useServerActivity,
  useServerList,
  useServerDetail,
  useVoicePresence,
  VOICE_WATCH_PAGE_SIZE,
  useServerUnreadSnapshots,
  type VoicePresenceAdapter,
  type ServerChannel,
  type ServerSummary,
  type ServersAdapter,
  type RoleMembersAdapter,
  type RolesAdapter,
  type ChannelRoleOverridesAdapter,
  type MemberRolesAdapter,
  type ProfileNamesReader,
  type ProfileSummariesReader,
  refreshProfileSummaries,
  type ModerationAdapter,
  type ChannelMessagesWithHistoryAdapter,
  type InvitationsAdapter,
  type ServerUnreadSnapshot,
  type UnreadAdapter,
  type RefreshSessionHandler,
  type OwnershipTransfersAdapter,
  type MessageSearchReader,
} from '@discordia/shared';
import { ChannelManagementBoard } from './ChannelManagementBoard';
import { EditChannelForm } from './EditChannelForm';
import { InvitationsPanel } from './InvitationsPanel';
import { DeleteChannelConfirmation } from './DeleteChannelConfirmation';
import { RolesPanel } from './RolesPanel';
import { MemberRolesEntry } from './MemberRolesEntry';
import { ModerationPanel } from './ModerationPanel';
import { useNavigationVisibility } from '../../core/useNavigationVisibility';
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

export function MarkAllRead({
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
        className="servers-quiet"
        disabled={state.markingAll}
        onClick={() => void state.markAll()}
      >
        {state.markingAll ? 'Marcando…' : 'Marcar todo como leído'}
      </button>
      {state.markAllError && (
        <ActionToast
          message={`No pudimos terminar de marcar todo. ${state.markAllError} Podés reintentar.`}
        />
      )}
    </div>
  );
}

function CommunityWelcome({ create }: { create: () => void }) {
  return (
    <header className="community-welcome">
      <div className="community-welcome-copy">
        <h1 data-dashboard-heading tabIndex={-1}>
          <span>Mis servidores</span>
          <span aria-hidden="true">.</span>
        </h1>
        <button className="servers-primary" onClick={create}>
          ＋ Crear servidor
        </button>
      </div>
      <div className="community-art" aria-hidden="true">
        <span className="community-art-orbit" />
        <span className="community-art-bubble community-art-bubble--back">
          <i />
          <i />
          <i />
        </span>
        <span className="community-art-bubble community-art-bubble--front">
          <i />
          <i />
          <i />
        </span>
        <span className="community-art-spark">✳</span>
        <span className="community-art-note">UN ESPACIO PARA CONECTAR</span>
      </div>
    </header>
  );
}

export function ServerList({
  state,
  unread,
  create,
  open,
  unreadAdapter,
}: {
  state: ReturnType<typeof useServerList>;
  unread: ReturnType<typeof useServerUnreadSnapshots>;
  create: () => void;
  open: (id: string) => void;
  unreadAdapter?: UnreadAdapter;
}) {
  return (
    <>
      <CommunityWelcome create={create} />
      <div className="dashboard-community-area">
        <ReadFeedback {...state} />
        <MarkAllRead
          state={unread}
          available={Boolean(unreadAdapter?.markAll)}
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
        <p className="community-section-label">TUS COMUNIDADES</p>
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
      </div>
    </>
  );
}

export function ServerDetails({
  departed,
  unavailable,
  id,
  adapter,
  rolesAdapter,
  channelRoleOverridesAdapter,
  roleMemberNamesReader,
  memberRolesAdapter,
  profileNamesReader,
  profileSummariesReader,
  moderationAdapter,
  openChannel,
  invitationsAdapter,
  unreadAdapter,
  voicePresenceAdapter,
  refreshSession,
  selectedChannelId,
  messagesAdapter,
  ownAvatarUrl,
  ownershipTransfersAdapter,
  messageSearchReader,
}: AdapterProps & {
  departed?: () => void;
  unavailable?: (id: string, reason?: string) => void;
  id: string;
  selectedChannelId?: string;
  messagesAdapter?: ChannelMessagesWithHistoryAdapter;
  ownAvatarUrl?: string | null;
  rolesAdapter: RolesAdapter & RoleMembersAdapter;
  channelRoleOverridesAdapter?: ChannelRoleOverridesAdapter;
  roleMemberNamesReader?: ProfileNamesReader;
  memberRolesAdapter?: RolesAdapter & MemberRolesAdapter;
  profileNamesReader?: ProfileNamesReader;
  profileSummariesReader?: ProfileSummariesReader;
  moderationAdapter?: ModerationAdapter;
  back: () => void;
  openChannel: (channelId: string) => void;
  invitationsAdapter?: InvitationsAdapter;
  unreadAdapter?: UnreadAdapter;
  voicePresenceAdapter?: VoicePresenceAdapter;
  refreshSession?: RefreshSessionHandler;
  ownershipTransfersAdapter?: OwnershipTransfersAdapter;
  messageSearchReader?: MessageSearchReader;
}) {
  const active = useNavigationVisibility();
  const state = useServerDetail(id, adapter, { active });
  // Discovery refreshes replace callbacks without representing a new denial.
  const withdraw = useEffectEvent((reason?: string) =>
    unavailable?.(id, reason),
  );
  useEffect(() => {
    if (state.accessDenied) withdraw(state.unavailableReason);
  }, [id, state.accessDenied, state.unavailableReason]);
  const voiceChannelIds =
    state.data?.channels
      .filter((channel) => channel.kind === 'voice')
      .map((channel) => channel.id) ?? [];
  const voicePresence = useVoicePresence(
    id,
    voiceChannelIds,
    state.error ? undefined : voicePresenceAdapter,
    refreshSession,
  );
  useEffect(() => {
    if (
      state.data?.channels.some(
        (channel) =>
          channel.id === selectedChannelId && channel.kind === 'voice',
      )
    )
      refreshProfileSummaries();
  }, [selectedChannelId, state.data?.channels]);
  const observeActivity = useServerActivity(
    id,
    adapter.metrics,
    active,
    !!state.data && !state.error,
  );
  const voiceChannelKey = voiceChannelIds.join(',');
  useEffect(() => {
    const index = voiceChannelKey.split(',').indexOf(selectedChannelId ?? '');
    if (selectedChannelId && index >= 0)
      voicePresence.setPage(Math.floor(index / VOICE_WATCH_PAGE_SIZE));
  }, [selectedChannelId, voiceChannelKey, voicePresence.setPage]);
  const unread = useServerUnreadSnapshots([id], unreadAdapter);
  const [managementSection, setManagementSection] =
    useState<ManagementSection>();
  const managementEntry = useRef<HTMLButtonElement>(null);
  const ownershipEntry = useRef<HTMLButtonElement>(null);
  const [showOwnershipTransfer, setShowOwnershipTransfer] = useState(false);
  const managementWorkspace = useRef<HTMLElement>(null);
  function selectManagement(section?: ManagementSection) {
    setManagementSection(section);
    requestAnimationFrame(() => {
      if (section) managementWorkspace.current?.focus();
      else managementEntry.current?.focus();
    });
  }
  useEffect(() => setManagementSection(undefined), [selectedChannelId]);
  const [confirmation, setConfirmation] = useState('');
  const [deletingChannel, setDeletingChannel] = useState<ServerChannel | null>(
    null,
  );
  const [editingChannel, setEditingChannel] = useState<ServerChannel | null>(
    null,
  );
  const [editingOpen, setEditingOpen] = useState(false);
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
  const searchEntry =
    state.data && messageSearchReader ? (
      <MessageSearchEntry
        server={state.data}
        reader={messageSearchReader}
        membersAdapter={memberRolesAdapter}
        namesReader={profileNamesReader}
        refreshSession={refreshSession}
      />
    ) : undefined;
  return (
    <div
      onPointerDownCapture={observeActivity}
      onKeyDownCapture={observeActivity}
      onScrollCapture={observeActivity}
      className={`server-workspace${!selectedChannelId ? ' server-workspace--overview' : ''}${managementSection ? ' server-workspace--management' : ''}`}
    >
      {state.data && (
        <ServerNavigationPanel
          search={searchEntry}
          departure={
            adapter.membership && departed ? (
              <LeaveServer
                server={state.data}
                adapter={adapter.membership}
                departed={departed}
              />
            ) : undefined
          }
          server={state.data}
          ownAvatarUrl={ownAvatarUrl}
          adapter={adapter}
          unread={unread.snapshots[id]}
          selectedChannelId={selectedChannelId}
          disabled={state.stale || state.loading}
          refresh={state.retry}
          openChannel={openChannel}
          hidden={Boolean(managementSection)}
          manage={() =>
            selectManagement(
              state.data?.canManageServerSettings ? 'general' : 'notifications',
            )
          }
          managementEntry={managementEntry}
          voicePresenceAdapter={state.error ? undefined : voicePresenceAdapter}
          voicePresence={voicePresence}
          refreshSession={refreshSession}
        />
      )}
      <div className="server-workspace-content">
        <ReadFeedback {...state} />
        {state.data &&
          showOwnershipTransfer &&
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
        {state.data && !selectedChannelId && !managementSection && (
          <section className="server-start server-welcome">
            <ServerBanner url={state.data.bannerUrl} />
            <p className="servers-eyebrow">TE DAMOS LA BIENVENIDA A</p>
            <h1>{state.data.name}</h1>
            <p>Propietario actual: {state.data.ownerMembershipId}</p>
            <p>Tu comunidad te espera. Sumate a la conversación.</p>
            {adapter.membership && memberRolesAdapter && (
              <OwnServerRoles
                serverId={id}
                membership={adapter.membership}
                adapter={memberRolesAdapter}
              />
            )}
            <p className="server-start-hint">
              Abrí un canal de texto para chatear o uno de voz para hablar con
              otras personas desde la barra de canales.
            </p>
          </section>
        )}
        {state.data && (
          <section
            className="server-detail"
            hidden={!managementSection}
            ref={managementWorkspace}
            tabIndex={-1}
          >
            <ServerManagement
              notifications={<NotificationMutes server={state.data} />}
              ownershipTransfer={
                state.data &&
                ownershipTransfersAdapter &&
                memberRolesAdapter &&
                profileNamesReader && (
                  <button
                    ref={ownershipEntry}
                    type="button"
                    className="servers-quiet"
                    onClick={() => setShowOwnershipTransfer(true)}
                  >
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                      width="22"
                      height="22"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.7"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      style={{ opacity: 0.7 }}
                    >
                      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M16 10h6m-3-3 3 3-3 3" />
                    </svg>
                    <span>Transferir propiedad</span>
                  </button>
                )
              }
              deletion={<ServerDeletionAction serverId={id} />}
              canManageSettings={state.data.canManageServerSettings === true}
              canViewMetrics={state.data.canViewMetrics === true}
              metrics={
                <ServerMetricsPanel
                  id={id}
                  adapter={adapter.metrics}
                  active={
                    managementSection === 'metrics' &&
                    state.data.canViewMetrics === true
                  }
                />
              }
              general={
                <ServerSettingsPanel
                  server={state.data}
                  adapter={adapter}
                  active={managementSection === 'general'}
                />
              }
              emojis={
                <CustomEmojisPanel
                  serverId={state.data.id}
                  adapter={adapter}
                  active={managementSection === 'emojis'}
                />
              }
              serverName={state.data.name}
              active={managementSection}
              select={selectManagement}
              channels={
                <>
                  {confirmation && (
                    <p className="servers-success" role="status">
                      {confirmation}
                    </p>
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
                      open={editingOpen && managementSection === 'channels'}
                      cancel={() => setEditingOpen(false)}
                      onClosed={() => setEditingChannel(null)}
                      updated={() => {
                        setEditingOpen(false);
                        state.retry();
                      }}
                    />
                  )}
                  {channelRoleOverridesAdapter && (
                    <ChannelPermissionsPanel
                      server={state.data}
                      adapter={channelRoleOverridesAdapter}
                      rolesAdapter={rolesAdapter}
                      refresh={state.retry}
                      stale={state.stale || state.loading}
                    />
                  )}
                  <ChannelManagementBoard
                    key={state.data.id}
                    disabled={
                      state.stale ||
                      state.loading ||
                      managementSection !== 'channels'
                    }
                    server={{
                      ...state.data,
                      channels: state.data.channels.filter(
                        (channel) => !deletedIds.includes(channel.id),
                      ),
                    }}
                    adapter={adapter}
                    refresh={state.retry}
                    openChannel={openChannel}
                    unread={unread.snapshots[id]}
                    created={() => {
                      state.retry();
                    }}
                    categoryCreated={() => {
                      state.retry();
                    }}
                    reordered={() => {
                      state.retry();
                    }}
                    onDelete={(channel) => {
                      setConfirmation('');
                      setDeletingChannel(channel);
                    }}
                    onEdit={(channel) => {
                      setConfirmation('');
                      setEditingChannel(channel);
                      setEditingOpen(true);
                    }}
                  />
                </>
              }
              roles={
                <RolesPanel
                  inline
                  active={managementSection === 'roles'}
                  serverId={state.data.id}
                  adapter={rolesAdapter}
                  memberRolesAdapter={memberRolesAdapter}
                  membershipAdapter={adapter.membership}
                  namesReader={roleMemberNamesReader}
                  ownAvatarUrl={ownAvatarUrl}
                />
              }
              members={
                <MemberRolesEntry
                  inline
                  serverId={state.data.id}
                  adapter={memberRolesAdapter}
                  profileNamesReader={profileNamesReader}
                  ownAvatarUrl={ownAvatarUrl}
                />
              }
              invitations={
                <>
                  {invitationsAdapter && (
                    <InvitationsPanel
                      inline
                      serverId={state.data.id}
                      adapter={invitationsAdapter}
                    />
                  )}
                </>
              }
              moderation={
                <>
                  <ForbiddenWordsPanel
                    serverId={state.data.id}
                    adapter={adapter}
                    allowed={
                      (state.data.canManageForbiddenWords ??
                        state.data.canManageServerSettings) === true &&
                      !state.error
                    }
                    active={managementSection === 'moderation'}
                  />
                  {moderationAdapter && (
                    <ModerationPanel
                      inline
                      active={managementSection === 'moderation'}
                      onClose={() => selectManagement()}
                      serverId={state.data.id}
                      adapter={moderationAdapter}
                      ownAvatarUrl={ownAvatarUrl}
                      enabled={
                        state.data.canBanMembers === true && !state.error
                      }
                      refreshNavigation={state.retry}
                    />
                  )}
                  {!state.data.canBanMembers && (
                    <p className="servers-hint">
                      No tenés permiso para moderar miembros en este servidor.
                    </p>
                  )}
                </>
              }
            />
          </section>
        )}
        {selectedChannelId && messagesAdapter && (
          <ServerChannelContent
            headerAction={searchEntry}
            serverId={id}
            channelId={selectedChannelId}
            state={state}
            messagesAdapter={messagesAdapter}
            rolesAdapter={rolesAdapter}
            ownAvatarUrl={ownAvatarUrl}
            profileNamesReader={profileNamesReader}
            profileSummariesReader={profileSummariesReader}
            voicePresence={voicePresence.channels[selectedChannelId]}
            unreadAdapter={unreadAdapter}
            moderationAdapter={moderationAdapter}
            customEmojisAdapter={adapter.customEmojis}
            refreshSession={refreshSession!}
            hidden={Boolean(managementSection)}
          />
        )}
      </div>
    </div>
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
    <article className="server-card" data-art={server.id.charCodeAt(0) % 3}>
      <div className="server-cover" aria-hidden="true">
        <span className="server-cover-orbit" />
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

export function ServerIconImage({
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
      <ServerInitials name={name} />
    </span>
  );
}
