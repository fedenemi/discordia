import type { useServerModeration } from '@discordia/shared';
import { AnimatePresence } from 'motion/react';

import { Modal } from '../../../../design/overlays';
import { Button, Field } from '../../../../design/primitives';
import { DialogActions, DialogError } from '../../../servers/ServerDialogs';

/** An error with a way to try the read again. */
export function Retry({
  text,
  onRetry,
}: {
  text: string;
  onRetry: () => void;
}) {
  return (
    <p className="admin-error" role="alert">
      {text}{' '}
      <button type="button" className="auth__link" onClick={onRetry}>
        Reintentar
      </button>
    </p>
  );
}

export type Moderation = ReturnType<typeof useServerModeration>;

type Props = { moderation: Moderation };

/**
 * After an unconfirmed write the shared owner keeps the intent and offers a
 * read-only check; resending blindly could apply the action twice.
 */
function Reconcile({ onCheck }: { onCheck: () => void }) {
  return (
    <Button variant="ghost" onClick={onCheck}>
      Comprobar
    </Button>
  );
}

function BanDialog({ moderation }: Props) {
  const { ban } = moderation;
  const member = ban.selected;
  if (!member) return null;
  return (
    <Modal title={`Banear a ${member.displayName}`} onClose={ban.cancel}>
      <p className="ui-modal__hint">
        Sale del servidor y no puede volver a entrar hasta que se levante el
        baneo.
      </p>
      <Field
        label="Motivo (opcional)"
        value={ban.reason}
        onChange={(event) => ban.setReason(event.target.value)}
        autoFocus
      />
      <DialogError message={ban.error} />
      <DialogActions onClose={ban.cancel}>
        {ban.uncertain ? (
          <Reconcile onCheck={() => void ban.reconcile()} />
        ) : null}
        <Button
          variant="danger"
          busy={ban.busy}
          onClick={() => void ban.submit()}
        >
          Banear
        </Button>
      </DialogActions>
    </Modal>
  );
}

function MuteDialog({ moderation }: Props) {
  const { mute } = moderation;
  const member = mute.selected;
  if (!member) return null;
  const revoke = mute.action === 'revoke';
  return (
    <Modal
      title={`${revoke ? 'Quitar el silencio a' : 'Silenciar a'} ${member.displayName}`}
      onClose={mute.cancel}
    >
      {revoke ? (
        <p className="ui-modal__hint">
          Va a poder volver a escribir y hablar de inmediato.
        </p>
      ) : (
        <Field
          label="Duración en minutos"
          type="number"
          min={1}
          value={mute.duration}
          onChange={(event) => mute.setDuration(event.target.value)}
          autoFocus
        />
      )}
      <DialogError message={mute.error} />
      <DialogActions onClose={mute.cancel}>
        {mute.uncertain && !revoke ? (
          <Reconcile onCheck={() => void mute.reconcile()} />
        ) : null}
        <Button busy={mute.busy} onClick={() => void mute.submit()}>
          {revoke ? 'Quitar silencio' : 'Silenciar'}
        </Button>
      </DialogActions>
    </Modal>
  );
}

function KickDialog({ moderation }: Props) {
  const { kick } = moderation;
  const member = kick.selected;
  if (!member) return null;
  return (
    <Modal title={`Expulsar a ${member.displayName}`} onClose={kick.cancel}>
      <p className="ui-modal__hint">
        Sale del servidor, pero puede volver con una invitación nueva.
      </p>
      <DialogError message={kick.error} />
      <DialogActions onClose={kick.cancel}>
        <Button
          variant="danger"
          busy={kick.busy}
          onClick={() => void kick.submit()}
        >
          Expulsar
        </Button>
      </DialogActions>
    </Modal>
  );
}

function RevokeBanDialog({ moderation }: Props) {
  const { revoke } = moderation;
  const ban = revoke.selected;
  if (!ban) return null;
  return (
    <Modal
      title={`Levantar el baneo de ${ban.displayName ?? 'este usuario'}`}
      onClose={revoke.cancel}
    >
      <p className="ui-modal__hint">
        Va a poder volver a entrar con una invitación.
      </p>
      <DialogError message={revoke.error} />
      <DialogActions onClose={revoke.cancel}>
        <Button busy={revoke.busy} onClick={() => void revoke.submit()}>
          Levantar baneo
        </Button>
      </DialogActions>
    </Modal>
  );
}

/**
 * The confirmation dialog for whichever moderation action is selected. The
 * shared owner allows one intent at a time, so at most one dialog is open.
 */
export function ModerationDialogs({ moderation }: Props) {
  return (
    <AnimatePresence>
      {moderation.ban.selected ? (
        <BanDialog key="ban" moderation={moderation} />
      ) : null}
      {moderation.mute.selected ? (
        <MuteDialog key="mute" moderation={moderation} />
      ) : null}
      {moderation.kick.selected ? (
        <KickDialog key="kick" moderation={moderation} />
      ) : null}
      {moderation.revoke.selected ? (
        <RevokeBanDialog key="revoke" moderation={moderation} />
      ) : null}
    </AnimatePresence>
  );
}

/** Last confirmed result of a moderation action, for a status line. */
export function moderationNotice(moderation: Moderation): string {
  return (
    moderation.ban.notice ||
    moderation.mute.notice ||
    moderation.kick.notice ||
    moderation.revoke.notice
  );
}
