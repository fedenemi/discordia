import { useEffect, useRef, useState } from 'react';
import {
  getActiveSession,
  useServerModeration,
  type ModerationAdapter,
} from '@discordia/shared';
import './moderation.css';
import { BanCatalog, RevokeBanConfirmation } from './BanCatalog';

type Props = {
  serverId: string;
  adapter: ModerationAdapter;
  enabled: boolean;
  refreshNavigation: () => void;
};
type State = ReturnType<typeof useServerModeration>;

export function ModerationPanel(props: Props) {
  const [opened, setOpened] = useState(false);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  return (
    <div className="moderation-entry">
      {props.enabled && (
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
      {opened && <ModerationWorkspace {...props} open={open} close={close} />}
    </div>
  );
}

/** Keep the hook owner mounted while collapsed so closing an uncertain command
 * cannot silently replace its idempotency key. Native dialog supplies focus
 * containment and restores the member button when confirmation ends.
 */
function ModerationWorkspace({
  open,
  close,
  ...props
}: Props & { open: boolean; close: () => void }) {
  const [section, setSection] = useState<'members' | 'bans'>('members');
  const state = useServerModeration(
    props.serverId,
    props.adapter,
    props.enabled,
    props.refreshNavigation,
    open && section === 'bans',
  );
  useBanCatalogFocus(
    open && section === 'bans' && state.available && !state.revoke.selected,
    state.bans.refresh,
  );
  return (
    <section
      hidden={!open || !props.enabled}
      className="moderation-panel"
      aria-label="Moderación de miembros"
    >
      <ModerationHeader state={state} close={close} />
      {!state.available ? (
        <p role="alert">
          La moderación ya no está disponible. Actualizá el servidor.
        </p>
      ) : (
        <ModerationSections
          state={state}
          section={section}
          setSection={setSection}
        />
      )}
      {state.ban.notice && <p role="status">{state.ban.notice}</p>}
      {state.mute.notice && <p role="status">{state.mute.notice}</p>}
      <BanConfirmation
        state={state}
        open={open && props.enabled && state.available}
        closePanel={close}
      />
      <RevokeBanConfirmation
        state={state}
        open={open && props.enabled && state.available}
        closePanel={close}
      />
      <MuteConfirmation
        state={state}
        open={open && props.enabled && state.available}
        closePanel={close}
      />
    </section>
  );
}

function ModerationSections({
  state,
  section,
  setSection,
}: {
  state: State;
  section: 'members' | 'bans';
  setSection: (section: 'members' | 'bans') => void;
}) {
  return (
    <>
      <div className="moderation-actions" aria-label="Secciones de moderación">
        <button
          type="button"
          aria-pressed={section === 'members'}
          disabled={Boolean(
            state.ban.selected || state.revoke.selected || state.mute.selected,
          )}
          onClick={() => setSection('members')}
        >
          Miembros
        </button>
        <button
          type="button"
          aria-pressed={section === 'bans'}
          disabled={Boolean(
            state.ban.selected || state.revoke.selected || state.mute.selected,
          )}
          onClick={() => setSection('bans')}
        >
          Baneos activos
        </button>
      </div>
      {section === 'members' ? (
        <ModerationMembers state={state} />
      ) : (
        <BanCatalog state={state} />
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

function ModerationMembers({ state }: { state: State }) {
  return (
    <>
      <RosterFeedback state={state} />
      <RosterControls state={state} />
      <MemberRows state={state} />
    </>
  );
}

function RosterFeedback({ state }: { state: State }) {
  const members = state.members;
  return (
    <>
      <p>
        Elegí un miembro para aplicar o levantar un mute temporal, o confirmar
        su baneo. Los permisos y la jerarquía determinan las acciones
        disponibles.
      </p>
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
      {members.loaded && (
        <p>
          {members.nextCursor
            ? 'Lista parcial; hay más miembros.'
            : 'Fin de las páginas disponibles.'}
        </p>
      )}
    </>
  );
}

function MemberRows({ state }: { state: State }) {
  const members = state.members;
  const locked = moderationLocked(state);
  return (
    <ul className="moderation-members">
      {members.members.map((member) => (
        <li key={member.membershipId}>
          <div>
            <strong>{member.displayName ?? 'Nombre no disponible'}</strong>
            <small>{member.userId}</small>
            {member.currentMute && (
              <small>
                Mute vigente hasta{' '}
                {new Date(member.currentMute.expiresAt).toLocaleString('es-AR')}
              </small>
            )}
          </div>
          {member.userId !== getActiveSession()?.identity.userId && (
            <div className="moderation-actions">
              <button
                type="button"
                aria-label={`${member.currentMute ? 'Levantar mute de' : 'Aplicar mute a'} ${member.displayName ?? member.userId}`}
                disabled={
                  !member.displayName ||
                  locked ||
                  members.loading ||
                  members.stale
                }
                onClick={() => state.mute.select(member)}
              >
                {member.currentMute ? 'Levantar mute' : 'Aplicar mute'}
              </button>
              <button
                type="button"
                aria-label={`Banear a ${member.displayName ?? member.userId}`}
                disabled={
                  !member.displayName ||
                  locked ||
                  members.loading ||
                  members.stale
                }
                onClick={() => state.ban.select(member)}
              >
                Banear
              </button>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

function moderationLocked(state: State) {
  return (
    state.ban.busy ||
    state.ban.uncertain ||
    state.revoke.busy ||
    state.revoke.uncertain ||
    state.mute.busy ||
    state.mute.uncertain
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
  const dialog = useRef<HTMLDialogElement>(null);
  const mute = state.mute;
  useEffect(() => {
    const element = dialog.current;
    if (open && mute.selected && !element?.open) element?.showModal();
    else if ((!open || !mute.selected) && element?.open) element.close();
    return () => {
      if (element?.open) element.close();
    };
  }, [open, mute.selected]);
  const applying = mute.action === 'apply';
  return (
    <dialog
      ref={dialog}
      className="moderation-confirmation"
      aria-labelledby="mute-confirm-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!mute.busy && !mute.uncertain) mute.cancel();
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
    </dialog>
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
  const dialog = useRef<HTMLDialogElement>(null);
  const ban = state.ban;
  useEffect(() => {
    const element = dialog.current;
    if (open && ban.selected && !element?.open) element?.showModal();
    else if ((!open || !ban.selected) && element?.open) element.close();
    return () => {
      if (element?.open) element.close();
    };
  }, [open, ban.selected]);
  return (
    <dialog
      ref={dialog}
      className="moderation-confirmation"
      aria-labelledby="ban-confirm-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!ban.busy && !ban.uncertain) ban.cancel();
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
    </dialog>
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
        disabled={state.ban.busy || state.revoke.busy || state.mute.busy}
      >
        Cerrar moderación
      </button>
    </header>
  );
}
