import type { useServerModeration } from '@discordia/shared';
import { useModerationConfirmationFocus } from './useModerationConfirmationFocus';

type Kick = ReturnType<typeof useServerModeration>['kick'];

/** Stay mounted with the command owner while hidden. Unknown results retain the
 * captured incarnation; closing this view never cancels a dispatched removal.
 */
export function KickMemberConfirmation({
  kick,
  open,
  close,
}: {
  kick: Kick;
  open: boolean;
  close: () => void;
}) {
  const panel = useModerationConfirmationFocus(
    open,
    kick.selected?.membershipId,
    'kick',
  );
  return (
    <section
      ref={panel}
      hidden={!open || !kick.selected}
      tabIndex={-1}
      role="region"
      aria-labelledby="kick-confirm-title"
      aria-busy={kick.busy}
      className="moderation-confirmation"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !kick.busy && !kick.uncertain) {
          event.stopPropagation();
          kick.cancel();
        }
      }}
    >
      <h2 id="kick-confirm-title">Confirmar expulsión</h2>
      <p>
        Vas a expulsar a <strong>{kick.selected?.displayName}</strong>.
      </p>
      <small>Cuenta: {kick.selected?.userId}</small>
      <p>
        Perderá el acceso al servidor y sus canales. Podrá volver con otra
        invitación válida.
      </p>
      {kick.error && <p role="alert">{kick.error}</p>}
      {kick.busy && <p role="status">Expulsando miembro…</p>}
      <KickActions kick={kick} close={close} />
    </section>
  );
}

function KickActions({ kick, close }: { kick: Kick; close: () => void }) {
  return (
    <div className="moderation-actions">
      {!kick.uncertain && (
        <button type="button" disabled={kick.busy} onClick={kick.cancel}>
          Cancelar expulsión
        </button>
      )}
      <button
        type="button"
        className="moderation-destructive"
        disabled={kick.busy}
        onClick={() => void kick.submit()}
      >
        {kick.busy
          ? 'Expulsando…'
          : kick.uncertain
            ? 'Reintentar esta expulsión'
            : 'Expulsar miembro'}
      </button>
      {kick.uncertain && (
        <button type="button" disabled={kick.busy} onClick={close}>
          Volver al servidor
        </button>
      )}
    </div>
  );
}
