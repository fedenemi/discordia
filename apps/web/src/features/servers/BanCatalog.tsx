import { ActionToast } from '../../components/ui/ActionToast';
import { useServerModeration } from '@discordia/shared';
import { useState } from 'react';
import { useModerationConfirmationFocus } from './useModerationConfirmationFocus';
import {
  AdministrationItem,
  matchesAdministrationSearch,
} from './AdministrationItem';
import { MessageAvatar } from '../messages/MessageAvatar';

type State = ReturnType<typeof useServerModeration>;
export function BanCatalog({ state }: { state: State }) {
  const [query, setQuery] = useState('');
  const bans = state.bans;
  const locked =
    Boolean(
      state.revoke.selected || state.ban.selected || state.mute.selected,
    ) ||
    state.revoke.busy ||
    state.revoke.uncertain ||
    state.ban.busy ||
    state.ban.uncertain ||
    state.mute.busy ||
    state.mute.uncertain;
  return (
    <section aria-label="Baneos activos" className="administration-directory">
      <input
        type="search"
        className="administration-search"
        placeholder="Buscar baneo"
        aria-label="Buscar baneo por miembro o motivo"
        value={query}
        disabled={locked}
        onChange={(event) => setQuery(event.target.value)}
      />
      <CatalogFeedback state={state} />
      <CatalogControls state={state} locked={locked} />
      <BanRows state={state} locked={locked} query={query} />
      {bans.nextCursor && (
        <button
          type="button"
          disabled={bans.loading || locked || bans.stale}
          onClick={bans.loadMore}
        >
          Cargar más baneos
        </button>
      )}
      {state.revoke.notice && <p role="status">{state.revoke.notice}</p>}
    </section>
  );
}

/** Keep intent in the existing hook. Return focus to the row, or refresh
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
  const confirmation = useModerationConfirmationFocus(
    open,
    revoke.selected?.id,
    'revoke',
  );
  return (
    <section
      ref={confirmation}
      hidden={!open || !revoke.selected}
      tabIndex={-1}
      role="region"
      aria-busy={revoke.busy}
      className="moderation-confirmation"
      aria-labelledby="revoke-ban-title"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !revoke.busy && !revoke.uncertain) {
          event.preventDefault();
          revoke.cancel();
        }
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
      {revoke.error && <ActionToast message={revoke.error} />}
      {revoke.busy && <p role="status">Revocando baneo…</p>}
      <RevocationActions state={state} closePanel={closePanel} />
    </section>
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

function CatalogControls({ state, locked }: { state: State; locked: boolean }) {
  const bans = state.bans;
  return (
    <div className="moderation-actions">
      {(bans.error || bans.stale) && (
        <button
          type="button"
          data-ban-refresh
          disabled={bans.loading || locked}
          onClick={() => void bans.refresh()}
        >
          Reintentar baneos
        </button>
      )}
      {bans.namesError && (
        <button
          type="button"
          disabled={bans.loading || locked}
          onClick={() => void bans.retryNames()}
        >
          Reintentar nombres
        </button>
      )}
    </div>
  );
}

function BanRows({
  state,
  locked,
  query,
}: {
  state: State;
  locked: boolean;
  query: string;
}) {
  const matches = state.bans.bans.filter((ban) =>
    matchesAdministrationSearch(
      query,
      ban.displayName ?? '',
      ban.userId,
      ban.reason ?? '',
    ),
  );
  return (
    <>
      {query.trim() && !matches.length && !state.bans.loading && (
        <p role="status">Sin coincidencias en los baneos cargados.</p>
      )}
      <ul className="moderation-members administration-list">
        {matches.map((ban) => (
          <BanRow key={ban.id} state={state} ban={ban} locked={locked} />
        ))}
      </ul>
    </>
  );
}

function BanRow({
  state,
  ban,
  locked,
}: {
  state: State;
  ban: State['bans']['bans'][number];
  locked: boolean;
}) {
  return (
    <AdministrationItem
      name={ban.displayName ?? 'Nombre no encontrado'}
      icon={<MessageAvatar />}
      badge="Baneado"
      locked={locked}
      forceOpen={state.revoke.selected?.id === ban.id}
    >
      <dl className="moderation-metadata">
        <div>
          <dt>Cuenta</dt>
          <dd>{ban.userId}</dd>
        </div>
        <div>
          <dt>Motivo</dt>
          <dd>{ban.reason ?? 'Sin motivo registrado'}</dd>
        </div>
        <div>
          <dt>Fecha</dt>
          <dd>{new Date(ban.createdAt).toLocaleString('es-AR')}</dd>
        </div>
      </dl>
      <div className="moderation-actions">
        <button
          type="button"
          data-moderation-revoke={ban.id}
          aria-label={`Revocar baneo de ${ban.displayName ?? ban.userId}`}
          disabled={locked || state.bans.loading || state.bans.stale}
          onClick={() => state.revoke.select(ban)}
        >
          Revocar baneo
        </button>
      </div>
    </AdministrationItem>
  );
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
