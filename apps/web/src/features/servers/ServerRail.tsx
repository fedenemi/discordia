import { DirectMessagesEntry } from '../directMessages/DirectSession';
import { NotificationCenterEntry } from '../notifications/ConnectedNotificationCenter';
import { ActionToast } from '../../components/ui/ActionToast';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  hasPendingServerMention,
  useOwnProfile,
  useServerMetadataScopes,
  type AuthenticatedUser,
  type ProfileReader,
  type useServerList,
  type useServerUnreadSnapshots,
  type UnreadAdapter,
  type ChannelMessagesWithHistoryAdapter,
} from '@discordia/shared';
import { useServerRail } from './useServerRail';
import { ServerInitials } from './ServerInitials';
import { VoiceConnectionIndicator } from '../voice/VoiceConnectionIndicator';
import { AccountIcon } from '../../components/ui/AccountIcon';
import { MessageAvatar } from '../messages/MessageAvatar';
import {
  ServerContextMenu,
  serverMenuTarget,
  type ServerMenuTarget,
} from './ServerContextMenu';
import { useMarkServerRead } from './useMarkServerRead';
import {
  tiltCard as tiltRailCard,
  resetCard as resetRailCard,
} from './cardHover';
import './server-rail.css';

type Props = {
  rail: ReturnType<typeof useServerRail>;
  list: Omit<ReturnType<typeof useServerList>, 'remove'>;
  unread: ReturnType<typeof useServerUnreadSnapshots>;
  user: AuthenticatedUser;
  reader?: ProfileReader;
  selected?: string;
  open: (id: string) => void;
  create: () => void;
  profile: () => void;
  logout: () => void;
  logoutBusy: boolean;
  logoutError: string;
  unreadAdapter?: UnreadAdapter;
  messagesAdapter: ChannelMessagesWithHistoryAdapter;
};

function Portrait({ name, uri }: { name: string; uri?: string | null }) {
  const [failed, setFailed] = useState<string>();
  return (
    <span className="rail-portrait" aria-hidden="true">
      {uri && uri !== failed ? (
        <img src={uri} alt="" onError={() => setFailed(uri)} />
      ) : (
        <ServerInitials name={name} />
      )}
    </span>
  );
}

type RailSearchProps = {
  expanded: boolean;
  expand: () => void;
  value: string;
  change: (value: string) => void;
};

function RailSearch({ expanded, expand, value, change }: RailSearchProps) {
  const focusInput = useRef(false);
  return (
    <div className="rail-search">
      <span className="rail-search-symbol" aria-hidden="true">
        <svg
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        >
          <circle cx="10.5" cy="10.5" r="6.5" />
          <path d="m16 16 5 5" />
        </svg>
      </span>
      {expanded ? (
        <input
          ref={(element) => {
            if (element && focusInput.current) {
              focusInput.current = false;
              element.focus();
            }
          }}
          type="search"
          aria-label="Buscar servidor"
          placeholder="Buscar servidor"
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(event) => change(event.target.value)}
        />
      ) : (
        <button
          aria-label="Buscar servidor"
          onClick={() => {
            focusInput.current = true;
            expand();
          }}
        />
      )}
    </div>
  );
}

function serverSearchText(value: string) {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase('es-AR');
}

function RailServers({
  list,
  unread,
  selected,
  open,
  rail,
  unreadAdapter,
  messagesAdapter,
  search,
}: Pick<
  Props,
  | 'list'
  | 'unread'
  | 'selected'
  | 'open'
  | 'rail'
  | 'unreadAdapter'
  | 'messagesAdapter'
> & { search: string }) {
  const [context, setContext] = useState<ServerMenuTarget>();
  const read = useMarkServerRead(unreadAdapter, messagesAdapter, unread.retry);
  const closeContext = useCallback((target: ServerMenuTarget) => {
    setContext((current) => (current === target ? undefined : current));
  }, []);
  useEffect(() => setContext(undefined), [selected]);
  const term = serverSearchText(search.trim());
  const { loading, loadingMore, error, nextCursor, loadMore } = list;
  const searchingAll =
    Boolean(term) && !error && (loading || Boolean(nextCursor));
  // The existing list owner serializes requests and retires stale responses.
  // Search drains its remaining pages, stopping on error or an inactive query.
  useEffect(() => {
    if (term && !loading && !loadingMore && !error && nextCursor) {
      void loadMore();
    }
  }, [term, loading, loadingMore, error, nextCursor, loadMore]);
  const servers = list.data.filter((server) =>
    serverSearchText(server.name).includes(term),
  );
  useServerMetadataScopes(servers.map((server) => server.id));
  return (
    <nav className="rail-list" aria-label="Servidores">
      <ActionToast
        message={read.feedback?.message}
        tone={read.feedback?.error ? 'error' : 'success'}
      />
      {list.loading && (
        <span role="status" className="rail-feedback">
          …<span className="rail-label">Cargando servidores…</span>
        </span>
      )}
      {list.error && (
        <button aria-label="Reintentar cargar servidores" onClick={list.retry}>
          <span aria-hidden="true">↻</span>
          <span className="rail-label">Reintentar</span>
        </button>
      )}
      {list.error && rail.expanded && <p role="alert">{list.error}</p>}
      {!list.loading && !list.error && !list.data.length && (
        <span className="rail-feedback" role="status">
          ∅<span className="rail-label">Sin servidores</span>
        </span>
      )}
      {searchingAll && <p role="status">Buscando en todos tus servidores…</p>}
      {term && list.error && list.nextCursor && (
        <p>La búsqueda está incompleta. Reintentá cargar los servidores.</p>
      )}
      {!list.loading &&
        !list.error &&
        !searchingAll &&
        list.data.length > 0 &&
        !servers.length && (
          <p role="status">No hay servidores que coincidan con tu búsqueda.</p>
        )}
      {servers.map((server) => (
        <button
          key={server.id}
          className="rail-card-button"
          title={server.name}
          onClick={() => rail.select(server.id, () => open(server.id))}
          onContextMenu={(event) => setContext(serverMenuTarget(event, server))}
          onKeyDown={(event) => {
            if (
              event.key === 'ContextMenu' ||
              (event.shiftKey && event.key === 'F10')
            ) {
              setContext(serverMenuTarget(event, server));
            }
          }}
          aria-haspopup="menu"
          aria-expanded={context?.server.id === server.id}
          onPointerMove={tiltRailCard}
          onPointerLeave={resetRailCard}
          onPointerCancel={resetRailCard}
          aria-label={`Ir a ${server.name}${
            hasPendingServerMention(unread.snapshots[server.id])
              ? ', menciones pendientes'
              : unread.snapshots[server.id]?.hasUnread
                ? ', mensajes sin leer'
                : ''
          }`}
          aria-current={selected === server.id ? 'page' : undefined}
          data-pressing={rail.pressing === server.id || undefined}
        >
          <span className="rail-card-surface" aria-hidden="true">
            <Portrait name={server.name} uri={server.iconUrl} />
            {hasPendingServerMention(unread.snapshots[server.id]) ? (
              <span
                className="rail-mention-badge"
                aria-label="Menciones pendientes"
              >
                @
              </span>
            ) : unread.snapshots[server.id]?.hasUnread ? (
              <span className="rail-unread" aria-hidden="true" />
            ) : null}
            <span className="rail-label">{server.name}</span>
          </span>
        </button>
      ))}
      {list.nextCursor && !term && (
        <button
          disabled={list.loadingMore}
          aria-label="Cargar más servidores en la barra lateral"
          onClick={() => void list.loadMore()}
        >
          <span aria-hidden="true">•••</span>
          <span className="rail-label">
            {list.loadingMore ? 'Cargando…' : 'Cargar más'}
          </span>
        </button>
      )}
      {rail.expanded && (
        <div className="rail-feedback">
          {!context && read.pending && (
            <p role="status">Marcando servidor como leído…</p>
          )}
        </div>
      )}
      {context && (
        <ServerContextMenu
          target={context}
          close={closeContext}
          read={read}
          open={(id) => rail.select(id, () => open(id))}
        />
      )}
    </nav>
  );
}

function RailSignOut({
  logout,
  logoutBusy,
  hidden,
}: Pick<Props, 'logout' | 'logoutBusy'> & { hidden: boolean }) {
  const label = logoutBusy ? 'Cerrando sesión…' : 'Cerrar sesión';
  return (
    <button
      className="rail-edit rail-sign-out"
      hidden={hidden}
      aria-label={label}
      title={label}
      disabled={logoutBusy}
      aria-busy={logoutBusy}
      onClick={logout}
    >
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M9 21H4V3h5M9 12h12m-5-5 5 5-5 5" />
      </svg>
    </button>
  );
}

function RailAccount({
  user,
  reader,
  profile,
  rail,
  logout,
  logoutBusy,
  logoutError,
}: Pick<
  Props,
  | 'user'
  | 'reader'
  | 'profile'
  | 'rail'
  | 'logout'
  | 'logoutBusy'
  | 'logoutError'
>) {
  const nameId = useId();
  const { state } = useOwnProfile(reader);
  const name =
    state.status === 'ready' ? state.profile.displayName : user.displayName;
  const edit = () => {
    rail.close();
    profile();
  };
  return (
    <div className="rail-account">
      <span className="rail-user-icon" aria-hidden="true">
        <MessageAvatar
          src={state.status === 'ready' ? state.profile.avatarUrl : null}
        />
      </span>
      <span id={nameId} className="rail-account-name" title={name}>
        {name}
      </span>
      <button
        className="rail-edit"
        hidden={!rail.expanded}
        aria-label="Editar perfil"
        aria-describedby={nameId}
        title="Editar perfil"
        onClick={edit}
      >
        <AccountIcon edit />
      </button>
      <RailSignOut
        logout={logout}
        logoutBusy={logoutBusy}
        hidden={!rail.expanded}
      />
      {rail.expanded && logoutError && <ActionToast message={logoutError} />}
    </div>
  );
}

export function ServerRail(props: Props) {
  const { rail } = props;
  const [search, setSearch] = useState('');
  return (
    <>
      {rail.expanded && (
        <div
          className="rail-backdrop"
          aria-hidden="true"
          onClick={() => rail.close(true)}
        />
      )}
      <aside
        className="primary-navigation server-rail"
        aria-label="Navegación principal"
        data-expanded={rail.expanded}
      >
        <div className="servers-sidebar rail-panel" {...rail.events}>
          <button
            ref={rail.toggle}
            aria-label={
              rail.expanded
                ? 'Contraer barra lateral'
                : 'Expandir barra lateral'
            }
            aria-expanded={rail.expanded}
            onClick={() => (rail.expanded ? rail.close() : rail.expand())}
          >
            <span className="rail-user-icon" aria-hidden="true">
              <svg
                width="26"
                height="26"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d={rail.expanded ? 'm15 5-7 7 7 7' : 'm9 5 7 7-7 7'} />
              </svg>
            </span>
            <span className="rail-label">Discordia</span>
          </button>
          <DirectMessagesEntry expanded={rail.expanded} close={rail.close} />
          <NotificationCenterEntry
            expanded={rail.expanded}
            close={rail.close}
          />
          <RailSearch
            expanded={rail.expanded}
            expand={rail.expand}
            value={search}
            change={setSearch}
          />
          <RailServers
            {...props}
            search={rail.expanded ? search : ''}
            open={(id) => {
              setSearch('');
              props.open(id);
            }}
          />
          <footer className="rail-footer">
            <RailUnreadFeedback unread={props.unread} />
            {props.unreadAdapter?.markAll && (
              <button
                className="rail-card-button rail-mark-all"
                aria-label="Marcar todo como leído"
                title="Marcar todo como leído"
                disabled={props.unread.markingAll}
                onClick={() => void props.unread.markAll()}
              >
                <span className="rail-card-surface" aria-hidden="true">
                  <span className="rail-user-icon">✓</span>
                  <span className="rail-label">Marcar todo como leído</span>
                </span>
              </button>
            )}
            {props.unread.markAllError && (
              <p className="rail-feedback" role="alert">
                No pudimos terminar de marcar todo. {props.unread.markAllError}
              </p>
            )}
            <span
              className="rail-divider rail-call-divider"
              aria-hidden="true"
            />
            <VoiceConnectionIndicator rail beforeOpen={() => rail.close()} />
            <span className="rail-divider" aria-hidden="true" />
            <button
              className="rail-card-button"
              aria-label="Crear servidor desde la barra lateral"
              onClick={() => {
                rail.close();
                props.create();
              }}
            >
              <span className="rail-card-surface" aria-hidden="true">
                <span className="rail-user-icon">
                  <svg
                    width="26"
                    height="26"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M12 4v16M4 12h16" />
                  </svg>
                </span>
                <span className="rail-label">Crear servidor</span>
              </span>
            </button>
            <span className="rail-divider" aria-hidden="true" />
            <RailAccount {...props} />
          </footer>
        </div>
      </aside>
    </>
  );
}

/** Freshness is passive feedback, separate from membership navigation. Keep
 * errors and recovery available to assistive technology even with the rail
 * collapsed; this presentation never polls or offers another snapshot request.
 */
function RailUnreadFeedback({ unread }: Pick<Props, 'unread'>) {
  const message =
    unread.health === 'recovering'
      ? 'Recuperando actividad sin leer…'
      : unread.error
        ? `Actividad sin leer desactualizada. ${unread.error}`
        : unread.health === 'stale'
          ? 'Actividad sin leer desactualizada.'
          : '';
  if (!message) return null;
  return (
    <span className="rail-unread-health" role="status" title={message}>
      <span aria-hidden="true">◦</span>
      <span className="visually-hidden">{message}</span>
    </span>
  );
}
