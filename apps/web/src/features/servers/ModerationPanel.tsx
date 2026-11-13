import { KickMemberConfirmation } from './KickMemberConfirmation';
import { ActionToast } from '../../components/ui/ActionToast';
import { useEffect, useRef, useState } from 'react';
import {
  getActiveSession,
  useModerationAudit,
  useServerModeration,
  useModerationReports,
  type ModerationAdapter,
} from '@discordia/shared';
import './moderation.css';
import { BanCatalog, RevokeBanConfirmation } from './BanCatalog';
import { useModerationConfirmationFocus } from './useModerationConfirmationFocus';
import {
  AdministrationItem,
  matchesAdministrationSearch,
} from './AdministrationItem';
import { MessageAvatar } from '../messages/MessageAvatar';
import { ModerationAudit } from './ModerationAudit';
import { ModerationReports } from './ModerationReports';

type Props = {
  serverId: string;
  adapter: ModerationAdapter;
  enabled: boolean;
  refreshNavigation: () => void;
  inline?: boolean;
  active?: boolean;
  onClose?: () => void;
  ownAvatarUrl?: string | null;
};
type State = ReturnType<typeof useServerModeration>;
type AuditState = ReturnType<typeof useModerationAudit>;
type ModerationSection = 'members' | 'bans' | 'audit' | 'reports';

export function ModerationPanel(props: Props) {
  const [opened, setOpened] = useState(false);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    if (props.inline) {
      props.onClose?.();
      return;
    }
    setOpen(false);
    trigger.current?.focus();
  };
  return (
    <div
      className={`moderation-entry${props.inline ? ' moderation-entry--inline' : ''}`}
    >
      {!props.inline && props.enabled && (
        <button
          type="button"
          ref={trigger}
          className="servers-primary"
          aria-expanded={open}
          onClick={() => {
            setOpened(true);
            setOpen(true);
          }}
        >
          Moderación
        </button>
      )}
      {(props.inline || opened) && (
        <ModerationWorkspace
          {...props}
          open={props.inline ? (props.active ?? true) : open}
          close={close}
        />
      )}
    </div>
  );
}

/** Keep the hook owner mounted while collapsed so closing an uncertain command
 * cannot silently replace its idempotency key. Inline confirmations move focus
 * to their card and restore the invoking row when they end. Inline
 * administration uses the section's visibility to suspend confirmations and ban
 * recovery listeners; resolving later returns to channels without retiring state.
 */
function ModerationWorkspace({
  open,
  close,
  ...props
}: Props & { open: boolean; close: () => void }) {
  const [section, setSection] = useState<ModerationSection>('members');
  const state = useServerModeration(
    props.serverId,
    props.adapter,
    props.enabled,
    props.refreshNavigation,
    open && section === 'bans',
  );
  const wasOpen = useRef(open);
  // The workspace stays mounted while hidden to preserve uncertain commands.
  // A completed roster can therefore predate joins made outside this panel.
  useEffect(() => {
    if (open && !wasOpen.current && state.members.loaded) {
      void state.members.refresh();
    }
    wasOpen.current = open;
  }, [open, state.members.loaded, state.members.refresh]);
  const audit = useModerationAudit(
    props.serverId,
    props.adapter,
    props.enabled && state.available,
    open && section === 'audit',
    props.refreshNavigation,
  );
  useBanCatalogFocus(
    open && section === 'bans' && state.available && !state.revoke.selected,
    state.bans.refresh,
  );
  const reports = useModerationReports(
    props.serverId,
    props.adapter,
    props.enabled,
    open && section === 'reports',
    props.refreshNavigation,
  );
  return (
    <section
      hidden={!open || !props.enabled}
      className="moderation-panel"
      aria-label="Moderación de miembros"
    >
      {!props.inline && <ModerationHeader state={state} close={close} />}
      {!state.available ? (
        <p role="alert">
          La moderación ya no está disponible. Actualizá el servidor.
        </p>
      ) : (
        <ModerationSections
          state={state}
          audit={audit}
          section={section}
          setSection={setSection}
          ownAvatarUrl={props.ownAvatarUrl}
          reports={reports}
        />
      )}
      {[state.ban.notice, state.mute.notice, state.kick.notice].map(
        (message) =>
          message ? (
            <ActionToast key={message} message={message} tone="success" />
          ) : null,
      )}
      <ModerationConfirmations
        state={state}
        open={open && props.enabled && state.available}
        close={close}
      />
    </section>
  );
}

/** All confirmations stay under the mounted owner across panel close/reopen. */
function ModerationConfirmations({
  state,
  open,
  close,
}: {
  state: State;
  open: boolean;
  close: () => void;
}) {
  return (
    <>
      <KickMemberConfirmation kick={state.kick} open={open} close={close} />
      <BanConfirmation state={state} open={open} closePanel={close} />
      <RevokeBanConfirmation state={state} open={open} closePanel={close} />
      <MuteConfirmation state={state} open={open} closePanel={close} />
    </>
  );
}

function ModerationSections({
  state,
  audit,
  section,
  setSection,
  ownAvatarUrl,
  reports,
}: {
  state: State;
  audit: AuditState;
  section: ModerationSection;
  setSection: (section: ModerationSection) => void;
  ownAvatarUrl?: string | null;
  reports: ReturnType<typeof useModerationReports>;
}) {
  const locked = Boolean(
    state.ban.selected ||
    state.revoke.selected ||
    state.mute.selected ||
    state.kick.selected ||
    reports.resolution.selected,
  );
  return (
    <>
      <div className="moderation-actions" aria-label="Secciones de moderación">
        <button
          type="button"
          aria-pressed={section === 'members'}
          disabled={locked}
          onClick={() => setSection('members')}
        >
          Miembros
        </button>
        <button
          type="button"
          aria-pressed={section === 'bans'}
          disabled={locked}
          onClick={() => setSection('bans')}
        >
          Baneos activos
        </button>
        <button
          type="button"
          aria-pressed={section === 'audit'}
          disabled={locked}
          onClick={() => setSection('audit')}
        >
          Registro de auditoría
        </button>
        {reports.available && (
          <button
            type="button"
            aria-pressed={section === 'reports'}
            disabled={locked}
            onClick={() => setSection('reports')}
          >
            Reportes
          </button>
        )}
      </div>
      {section === 'members' ? (
        <ModerationMembers state={state} ownAvatarUrl={ownAvatarUrl} />
      ) : section === 'bans' ? (
        <BanCatalog state={state} />
      ) : section === 'audit' ? (
        <ModerationAudit state={audit} />
      ) : (
        <ModerationReports state={reports} />
      )}
    </>
  );
}

/** A visible catalog recovers on browser focus/visibility without polling or writes. */
function useBanCatalogFocus(visible: boolean, refresh: () => Promise<void>) {
  useEffect(() => {
    if (!visible) return;
    const read = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    window.addEventListener('focus', read);
    document.addEventListener('visibilitychange', read);
    return () => {
      window.removeEventListener('focus', read);
      document.removeEventListener('visibilitychange', read);
    };
  }, [visible, refresh]);
}

function ModerationMembers({
  state,
  ownAvatarUrl,
}: {
  state: State;
  ownAvatarUrl?: string | null;
}) {
  const [query, setQuery] = useState('');
  return (
    <div className="administration-directory">
      <input
        type="search"
        className="administration-search"
        placeholder="Buscar miembro"
        aria-label="Buscar miembro para moderar"
        value={query}
        disabled={moderationLocked(state)}
        onChange={(event) => setQuery(event.target.value)}
      />
      <RosterFeedback state={state} />
      <RosterControls state={state} />
      <MemberRows state={state} query={query} ownAvatarUrl={ownAvatarUrl} />
    </div>
  );
}

function RosterFeedback({ state }: { state: State }) {
  const members = state.members;
  return (
    <>
      {members.loading && <p role="status">Cargando miembros…</p>}
      {members.error && <p role="alert">{members.error.message}</p>}
      {members.stale && <p role="status">La lista está desactualizada.</p>}
      {members.loaded && members.members.length === 0 && (
        <p>No hay miembros en la página cargada.</p>
      )}
      {members.namesError && (
        <p role="alert">
          No pudimos consultar todos los nombres. Los miembros sin nombre no se
          pueden seleccionar.
        </p>
      )}
    </>
  );
}

function RosterControls({ state }: { state: State }) {
  const members = state.members;
  const locked = moderationLocked(state);
  return (
    <>
      <div className="moderation-actions">
        <button
          type="button"
          data-moderation-refresh
          disabled={members.loading || locked}
          onClick={() => void members.refresh()}
        >
          Actualizar miembros
        </button>
        {members.namesError && (
          <button
            type="button"
            disabled={members.loading || locked}
            onClick={() => void members.retryNames()}
          >
            Reintentar nombres
          </button>
        )}
      </div>
      {members.nextCursor && (
        <button
          type="button"
          disabled={members.loading || locked}
          onClick={members.loadMore}
        >
          Cargar más miembros
        </button>
      )}
    </>
  );
}

function MemberRows({
  state,
  query,
  ownAvatarUrl,
}: {
  state: State;
  query: string;
  ownAvatarUrl?: string | null;
}) {
  const matches = state.members.members.filter((member) =>
    matchesAdministrationSearch(query, member.displayName ?? '', member.userId),
  );
  return (
    <>
      {query.trim() && !matches.length && !state.members.loading && (
        <p role="status">Sin coincidencias en los miembros cargados.</p>
      )}
      <ul className="moderation-members administration-list">
        {matches.map((member) => (
          <ModerationMember
            key={member.membershipId}
            state={state}
            member={member}
            ownAvatarUrl={ownAvatarUrl}
          />
        ))}
      </ul>
    </>
  );
}

type Member = State['members']['members'][number];
function ModerationMember({
  state,
  member,
  ownAvatarUrl,
}: {
  state: State;
  member: Member;
  ownAvatarUrl?: string | null;
}) {
  const self = member.userId === getActiveSession()?.identity.userId;
  const selected =
    state.ban.selected?.membershipId === member.membershipId ||
    state.mute.selected?.membershipId === member.membershipId ||
    state.kick.selected?.membershipId === member.membershipId;
  return (
    <AdministrationItem
      name={member.displayName ?? 'Nombre no disponible'}
      icon={<MessageAvatar src={self ? ownAvatarUrl : undefined} />}
      badge={member.currentMute ? 'Silenciado' : self ? 'Vos' : undefined}
      locked={moderationLocked(state)}
      forceOpen={selected}
    >
      <small>Cuenta: {member.userId}</small>
      {member.currentMute && (
        <p>
          Silenciado hasta{' '}
          {new Date(member.currentMute.expiresAt).toLocaleString('es-AR')}
        </p>
      )}
      {!self && <MemberActions state={state} member={member} />}
    </AdministrationItem>
  );
}

function MemberActions({ state, member }: { state: State; member: Member }) {
  const disabled =
    !member.displayName ||
    moderationLocked(state) ||
    state.members.loading ||
    state.members.stale;
  return (
    <div className="moderation-actions">
      {state.kick.supported && (
        <button
          type="button"
          className="moderation-destructive"
          data-moderation-kick={member.membershipId}
          aria-label={`Expulsar a ${member.displayName ?? member.userId}`}
          disabled={disabled}
          onClick={() => state.kick.select(member)}
        >
          Expulsar
        </button>
      )}

      <button
        type="button"
        data-moderation-mute={member.membershipId}
        aria-label={`${member.currentMute ? 'Levantar mute de' : 'Aplicar mute a'} ${member.displayName ?? member.userId}`}
        disabled={disabled}
        onClick={() => state.mute.select(member)}
      >
        {member.currentMute ? 'Levantar mute' : 'Aplicar mute'}
      </button>
      <button
        type="button"
        className="moderation-destructive"
        data-moderation-ban={member.membershipId}
        aria-label={`Banear a ${member.displayName ?? member.userId}`}
        disabled={disabled}
        onClick={() => state.ban.select(member)}
      >
        Banear
      </button>
    </div>
  );
}

function moderationLocked(state: State) {
  return (
    Boolean(
      state.ban.selected ||
      state.revoke.selected ||
      state.mute.selected ||
      state.kick.selected,
    ) ||
    state.ban.busy ||
    state.ban.uncertain ||
    state.revoke.busy ||
    state.revoke.uncertain ||
    state.mute.busy ||
    state.mute.uncertain ||
    state.kick.busy ||
    state.kick.uncertain
  );
}

function MuteConfirmation({
  state,
  open,
  closePanel,
}: {
  state: State;
  open: boolean;
  closePanel: () => void;
}) {
  const mute = state.mute;
  const confirmation = useModerationConfirmationFocus(
    open,
    mute.selected?.membershipId,
    'mute',
  );
  const applying = mute.action === 'apply';
  return (
    <section
      ref={confirmation}
      hidden={!open || !mute.selected}
      tabIndex={-1}
      role="region"
      aria-busy={mute.busy}
      className="moderation-confirmation"
      aria-labelledby="mute-confirm-title"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !mute.busy && !mute.uncertain) {
          event.preventDefault();
          mute.cancel();
        }
      }}
    >
      <h2 id="mute-confirm-title">
        {applying ? 'Aplicar mute temporal' : 'Levantar mute temporal'}
      </h2>
      <p>
        Miembro: <strong>{mute.selected?.displayName}</strong>
      </p>
      {applying ? (
        <label>
          Duración del mute en minutos
          <input
            aria-label="Duración del mute en minutos"
            inputMode="numeric"
            value={mute.duration}
            disabled={mute.busy || mute.uncertain}
            onChange={(event) => mute.setDuration(event.target.value)}
          />
        </label>
      ) : (
        <p>
          Vigente hasta{' '}
          {mute.selected?.currentMute
            ? new Date(mute.selected.currentMute.expiresAt).toLocaleString(
                'es-AR',
              )
            : 'una fecha no disponible'}
          .
        </p>
      )}
      {mute.error && <p role="alert">{mute.error}</p>}
      {mute.busy && <p role="status">Consultando la acción…</p>}
      <div className="moderation-actions">
        {!mute.uncertain && (
          <button type="button" disabled={mute.busy} onClick={mute.cancel}>
            Cancelar
          </button>
        )}
        {applying && mute.uncertain && (
          <button
            type="button"
            disabled={mute.busy}
            onClick={() => void mute.reconcile()}
          >
            Consultar estado
          </button>
        )}
        <button
          type="button"
          className="moderation-destructive"
          disabled={mute.busy}
          onClick={() => void mute.submit()}
        >
          {mute.busy
            ? 'Esperando…'
            : mute.uncertain
              ? 'Reintentar la misma acción'
              : applying
                ? 'Aplicar mute'
                : 'Levantar mute'}
        </button>
        {mute.uncertain && (
          <button type="button" disabled={mute.busy} onClick={closePanel}>
            Cerrar y resolver después
          </button>
        )}
      </div>
    </section>
  );
}

function BanConfirmation({
  state,
  open,
  closePanel,
}: {
  state: State;
  open: boolean;
  closePanel: () => void;
}) {
  const ban = state.ban;
  const confirmation = useModerationConfirmationFocus(
    open,
    ban.selected?.membershipId,
    'ban',
  );
  return (
    <section
      ref={confirmation}
      hidden={!open || !ban.selected}
      tabIndex={-1}
      role="region"
      aria-busy={ban.busy}
      className="moderation-confirmation"
      aria-labelledby="ban-confirm-title"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !ban.busy && !ban.uncertain) {
          event.preventDefault();
          ban.cancel();
        }
      }}
    >
      <h2 id="ban-confirm-title">Confirmar baneo</h2>
      <p>
        Vas a banear a <strong>{ban.selected?.displayName}</strong>.
      </p>
      <small>{ban.selected?.userId}</small>
      <p>
        Perderá acceso al servidor y no podrá volver con invitaciones mientras
        el baneo esté activo. La acción afecta al usuario aunque salga y vuelva
        a unirse.
      </p>
      <BanReason state={state} />
      <BanActions state={state} closePanel={closePanel} />
    </section>
  );
}

function BanReason({ state }: { state: State }) {
  const ban = state.ban;
  return (
    <>
      <label htmlFor="ban-reason">Motivo (opcional)</label>
      <textarea
        id="ban-reason"
        aria-describedby="ban-reason-limit"
        value={ban.reason}
        disabled={ban.busy || ban.uncertain}
        onChange={(event) => ban.setReason(event.target.value)}
      />
      <p id="ban-reason-limit">Hasta 500 caracteres.</p>
      {ban.error && <p role="alert">{ban.error}</p>}
      {ban.busy && <p role="status">Consultando la acción…</p>}
    </>
  );
}

function BanActions({
  state,
  closePanel,
}: {
  state: State;
  closePanel: () => void;
}) {
  const ban = state.ban;
  return (
    <div className="moderation-actions">
      {!ban.uncertain && (
        <button type="button" disabled={ban.busy} onClick={ban.cancel}>
          Cancelar
        </button>
      )}
      {ban.uncertain && (
        <button
          type="button"
          disabled={ban.busy}
          onClick={() => void ban.reconcile()}
        >
          Consultar estado
        </button>
      )}
      <button
        type="button"
        className="moderation-destructive"
        disabled={ban.busy}
        onClick={() => void ban.submit()}
      >
        {ban.busy
          ? 'Esperando…'
          : ban.uncertain
            ? 'Reintentar la misma acción'
            : 'Banear miembro'}
      </button>
      {ban.uncertain && (
        <button type="button" disabled={ban.busy} onClick={closePanel}>
          Cerrar y resolver después
        </button>
      )}
    </div>
  );
}

function ModerationHeader({
  state,
  close,
}: {
  state: State;
  close: () => void;
}) {
  return (
    <header>
      <h2>Moderación de miembros</h2>
      <button
        type="button"
        onClick={close}
        disabled={
          state.ban.busy ||
          state.revoke.busy ||
          state.mute.busy ||
          state.kick.busy
        }
      >
        Cerrar moderación
      </button>
    </header>
  );
}
