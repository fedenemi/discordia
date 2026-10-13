import { useEffect, useRef } from 'react';
import { useServerModeration } from '@discordia/shared';

type State = ReturnType<typeof useServerModeration>;
export function BanCatalog({ state }: { state: State }) {
  const bans = state.bans;
  const locked =
    state.revoke.busy ||
    state.revoke.uncertain ||
    state.ban.busy ||
    state.ban.uncertain;
  return (
    <section aria-label="Baneos activos">
      <h3>Baneos activos</h3>
      <CatalogFeedback state={state} />
      <CatalogControls state={state} />
      <BanRows state={state} locked={locked} />
      {bans.nextCursor && (
        <button
          type="button"
          disabled={bans.loading || locked || bans.stale}
          onClick={bans.loadMore}
        >
          Cargar más baneos
        </button>
      )}
      {bans.loaded && (
        <p>
          {bans.nextCursor
            ? 'Lista parcial; hay más baneos.'
            : 'Fin de las páginas disponibles.'}
        </p>
      )}
      {state.revoke.notice && <p role="status">{state.revoke.notice}</p>}
    </section>
  );
}

/** Keep intent outside the native dialog. Return focus to the row, or refresh
 * when success removed it; Escape cancels only before an uncertain dispatch.
 */
export function RevokeBanConfirmation({
  state,
  open,
  closePanel,
}: {
  state: State;
  open: boolean;
  closePanel: () => void;
}) {
  const revoke = state.revoke;
  const dialog = useRevocationDialog(open, revoke.selected);
  return (
    <dialog
      ref={dialog}
      className="moderation-confirmation"
      aria-labelledby="revoke-ban-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!revoke.busy && !revoke.uncertain) revoke.cancel();
      }}
    >
      <h2 id="revoke-ban-title">Confirmar revocación</h2>
      <p>
        Vas a revocar el baneo de{' '}
        <strong>
          {revoke.selected?.displayName ?? 'Nombre no encontrado'}
        </strong>
        .
      </p>
      <small>{revoke.selected?.userId}</small>
      <p>Motivo: {revoke.selected?.reason ?? 'Sin motivo registrado'}</p>
      {revoke.selected && (
        <p>
          Fecha: {new Date(revoke.selected.createdAt).toLocaleString('es-AR')}
        </p>
      )}
      <p>
        Podrá volver con una invitación válida. No se reincorporará
        automáticamente al servidor.
      </p>
      {revoke.error && <p role="alert">{revoke.error}</p>}
      {revoke.busy && <p role="status">Revocando baneo…</p>}
      <RevocationActions state={state} closePanel={closePanel} />
    </dialog>
  );
}

function CatalogFeedback({ state }: { state: State }) {
  const bans = state.bans;
  return (
    <>
      {bans.loading && <p role="status">Cargando baneos…</p>}
      {bans.error && <p role="alert">{bans.error.message}</p>}
      {bans.stale && (
        <p role="status">
          La lista está desactualizada. Actualizá antes de revocar.
        </p>
      )}
      {bans.loaded && !bans.loading && bans.bans.length === 0 && (
        <p>No hay baneos activos en las páginas cargadas.</p>
      )}
      {bans.namesError && (
        <p role="alert">
          No pudimos encontrar todos los nombres. Podés identificar al usuario
          por su UUID.
        </p>
      )}
    </>
  );
}

function CatalogControls({ state }: { state: State }) {
  const bans = state.bans;
  return (
    <div className="moderation-actions">
      <button
        type="button"
        data-ban-refresh
        disabled={bans.loading || state.revoke.busy}
        onClick={() => void bans.refresh()}
      >
        Actualizar baneos
      </button>
      {bans.namesError && (
        <button
          type="button"
          disabled={bans.loading}
          onClick={() => void bans.retryNames()}
        >
          Reintentar nombres
        </button>
      )}
    </div>
  );
}

function BanRows({ state, locked }: { state: State; locked: boolean }) {
  const bans = state.bans;
  return (
    <ul className="moderation-members">
      {bans.bans.map((ban) => (
        <li key={ban.id}>
          <div>
            <strong>{ban.displayName ?? 'Nombre no encontrado'}</strong>
            <small>{ban.userId}</small>
            <p>Motivo: {ban.reason ?? 'Sin motivo registrado'}</p>
            <small>
              Fecha: {new Date(ban.createdAt).toLocaleString('es-AR')}
            </small>
          </div>
          <button
            type="button"
            aria-label={`Revocar baneo de ${ban.displayName ?? ban.userId}`}
            disabled={locked || bans.loading || bans.stale}
            onClick={() => state.revoke.select(ban)}
          >
            Revocar
          </button>
        </li>
      ))}
    </ul>
  );
}

function useRevocationDialog(
  open: boolean,
  selected: State['revoke']['selected'],
) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement;
    if (open && selected && !element?.open) element?.showModal();
    return () => {
      if (!element?.open) return;
      element.close();
      if (
        previous instanceof HTMLElement &&
        previous.isConnected &&
        !previous.matches(':disabled') &&
        !previous.closest('[hidden]')
      )
        previous.focus();
      else restoreCatalogFocus(element);
    };
  }, [open, selected]);
  return dialog;
}

function restoreCatalogFocus(dialog: HTMLDialogElement) {
  const panel = dialog.closest('.moderation-panel');
  const target = panel?.hasAttribute('hidden')
    ? document.querySelector<HTMLButtonElement>('.moderation-entry > button')
    : (panel?.querySelector<HTMLButtonElement>(
        '[data-ban-refresh]:not(:disabled)',
      ) ??
      panel?.querySelector<HTMLButtonElement>(
        'button[aria-pressed="true"]:not(:disabled)',
      ));
  target?.focus();
}

function RevocationActions({
  state,
  closePanel,
}: {
  state: State;
  closePanel: () => void;
}) {
  const revoke = state.revoke;
  return (
    <div className="moderation-actions">
      {!revoke.uncertain && (
        <button type="button" disabled={revoke.busy} onClick={revoke.cancel}>
          Cancelar
        </button>
      )}
      <button
        type="button"
        disabled={revoke.busy}
        onClick={() => void revoke.submit()}
      >
        {revoke.busy
          ? 'Esperando…'
          : revoke.uncertain
            ? 'Reintentar la misma acción'
            : 'Revocar baneo'}
      </button>
      {revoke.uncertain && (
        <button type="button" disabled={revoke.busy} onClick={closePanel}>
          Cerrar y resolver después
        </button>
      )}
    </div>
  );
}
