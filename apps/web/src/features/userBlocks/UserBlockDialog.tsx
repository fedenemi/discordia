import { useEffect, useRef, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useUserBlock } from '@discordia/shared';

export type UserBlockTarget = Readonly<{
  userId: string;
  name: string;
}>;

type Props = Readonly<{
  target: UserBlockTarget;
  close: () => void;
  changed?: (blocked: boolean) => void;
  restoreFocus?: () => void;
}>;

function trapFocus(
  event: KeyboardEvent<HTMLDivElement>,
  locked: boolean,
  close: () => void,
) {
  if (event.key === 'Escape') {
    event.preventDefault();
    if (!locked) close();
    return;
  }
  if (event.key !== 'Tab') return;
  const buttons = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
      'button:not(:disabled)',
    ),
  ];
  if (!buttons.length) {
    event.preventDefault();
    event.currentTarget.focus();
  } else if (event.shiftKey && document.activeElement === buttons[0]) {
    event.preventDefault();
    buttons.at(-1)?.focus();
  } else if (!event.shiftKey && document.activeElement === buttons.at(-1)) {
    event.preventDefault();
    buttons[0]?.focus();
  }
}

/** Reads the current Users-owned state before offering either mutation. A lost
 * write response exposes reconciliation only; it never repeats the command.
 */
export function UserBlockDialog({
  target,
  close,
  changed,
  restoreFocus,
}: Props) {
  const state = useUserBlock(target.userId);
  const dialog = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef(restoreFocus);
  restoreFocusRef.current = restoreFocus;
  const locked = state.phase === 'pending';
  const ready =
    (state.phase === 'ready' || state.phase === 'pending') &&
    state.blocked !== null;
  const desired = ready ? !state.blocked : null;

  useEffect(() => {
    if (state.phase === 'idle') void state.inspect();
  }, [state.phase, state.inspect]);
  useEffect(() => {
    dialog.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = overflow;
      restoreFocusRef.current?.();
    };
  }, []);

  async function confirm() {
    if (desired === null) return;
    const result = desired ? await state.block() : await state.unblock();
    if (result.confirmed && result.blocked === desired) {
      changed?.(desired);
      close();
    }
  }

  const title = ready
    ? state.blocked
      ? `¿Desbloquear a ${target.name}?`
      : `¿Bloquear a ${target.name}?`
    : `Contacto privado con ${target.name}`;
  return createPortal(
    <div
      className="message-confirmation-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget && !locked) close();
      }}
    >
      <div
        ref={dialog}
        className="message-confirmation user-block-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="user-block-title"
        aria-describedby="user-block-description"
        aria-busy={state.phase === 'loading' || locked}
        tabIndex={-1}
        onKeyDown={(event) => trapFocus(event, locked, close)}
      >
        <h2 id="user-block-title">{title}</h2>
        <p id="user-block-description">
          {ready && state.blocked
            ? 'Podrá volver a enviarte mensajes directos e iniciar llamadas privadas.'
            : ready
              ? 'No podrá enviarte nuevos mensajes directos ni iniciar llamadas privadas. El historial anterior se conserva.'
              : 'Estamos comprobando el estado confirmado por Users.'}
        </p>
        {ready && !state.blocked && (
          <p className="user-block-scope">
            Los mensajes y canales de servidores no cambian.
          </p>
        )}
        {state.error && <p role="alert">{state.error}</p>}
        <div className="message-edit-actions">
          <button type="button" disabled={locked} onClick={close}>
            Cancelar
          </button>
          {ready && (
            <button
              type="button"
              className={state.blocked ? 'servers-primary' : 'servers-danger'}
              disabled={locked}
              onClick={() => void confirm()}
            >
              {locked
                ? 'Confirmando…'
                : state.blocked
                  ? 'Desbloquear'
                  : 'Bloquear'}
            </button>
          )}
          {!ready && state.phase !== 'loading' && state.phase !== 'pending' && (
            <button type="button" onClick={() => void state.inspect()}>
              Comprobar estado
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
