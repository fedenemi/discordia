import { useEffect, useRef, useState } from 'react';
import {
  getActiveSession,
  useServerModeration,
  type ModerationAdapter,
} from '@discordia/shared';
import './moderation.css';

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
  const state = useServerModeration(
    props.serverId,
    props.adapter,
    props.enabled,
    props.refreshNavigation,
  );
  return (
    <section
      hidden={!open || !props.enabled}
      className="moderation-panel"
      aria-label="Moderación de miembros"
    >
      <header>
        <h2>Moderación de miembros</h2>
        <button type="button" onClick={close} disabled={state.ban.busy}>
          Cerrar moderación
        </button>
      </header>
      {!state.available ? (
        <p role="alert">
          La moderación ya no está disponible. Actualizá el servidor.
        </p>
      ) : (
        <ModerationMembers state={state} />
      )}
      {state.ban.notice && <p role="status">{state.ban.notice}</p>}
      <BanConfirmation
        state={state}
        open={open && props.enabled && state.available}
        closePanel={close}
      />
    </section>
  );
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
        Elegí un miembro para confirmar su baneo. Los permisos y la jerarquía
        determinan a quién podés banear.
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
  const locked = state.ban.busy || state.ban.uncertain;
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
  const locked = state.ban.busy || state.ban.uncertain;
  return (
    <ul className="moderation-members">
      {members.members.map((member) => (
        <li key={member.membershipId}>
          <div>
            <strong>{member.displayName ?? 'Nombre no disponible'}</strong>
            <small>{member.userId}</small>
          </div>
          {member.userId !== getActiveSession()?.identity.userId && (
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
          )}
        </li>
      ))}
    </ul>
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
