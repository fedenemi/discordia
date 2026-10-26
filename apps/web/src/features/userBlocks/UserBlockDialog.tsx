import { useActionToasts, useUserBlock } from '@discordia/shared';
import { ActionToast } from '../../components/ui/ActionToast';
import { useEffect, useLayoutEffect, useRef, type SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';

import './user-blocks.css';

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

/** Profile already occupies the browser's modal top layer. A body portal alone
 * cannot paint above it or receive focus, so this confirmation must join that
 * layer with showModal(). Native modality owns keyboard containment.
 *
 * Only release a scroll lock acquired here: Profile may already own one and
 * may leave while this confirmation is mounted. Close before restoring focus
 * so the originating control is no longer inert.
 */
function useBlockDialog(
  locked: boolean,
  close: Props['close'],
  restoreFocus: Props['restoreFocus'],
) {
  const dialog = useRef<HTMLDialogElement>(null);
  const restoreFocusRef = useRef(restoreFocus);
  restoreFocusRef.current = restoreFocus;
  useLayoutEffect(() => {
    const element = dialog.current!;
    const trigger = document.activeElement;
    const overflow = document.body.style.overflow;
    const ownsScrollLock = overflow !== 'hidden';
    element.showModal();
    element.querySelector<HTMLButtonElement>('button')?.focus();
    if (ownsScrollLock) document.body.style.overflow = 'hidden';
    return () => {
      element.close();
      if (ownsScrollLock) document.body.style.overflow = overflow;
      if (restoreFocusRef.current) restoreFocusRef.current();
      else if (trigger instanceof HTMLElement && trigger.isConnected)
        trigger.focus();
    };
  }, []);
  function dismiss(event: SyntheticEvent<HTMLDialogElement>) {
    event.stopPropagation();
    if (event.type === 'cancel' || event.target === event.currentTarget) {
      // Backdrop pointer focus would otherwise run after unmount and steal
      // the originating control's restored focus.
      event.preventDefault();
      if (!locked) close();
    }
  }
  return { ref: dialog, onCancel: dismiss, onPointerDown: dismiss };
}

type BlockState = ReturnType<typeof useUserBlock>;

function UserBlockContent({
  target,
  state,
}: {
  target: UserBlockTarget;
  state: BlockState;
}) {
  const ready =
    (state.phase === 'ready' || state.phase === 'pending') &&
    state.blocked !== null;
  const title = ready
    ? state.blocked
      ? `¿Desbloquear a ${target.name}?`
      : `¿Bloquear a ${target.name}?`
    : `Contacto privado con ${target.name}`;
  return (
    <>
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
      {state.error && <ActionToast message={state.error} />}
    </>
  );
}

function UserBlockActions({
  state,
  close,
  confirm,
}: {
  state: BlockState;
  close: () => void;
  confirm: () => Promise<void>;
}) {
  const locked = state.phase === 'pending';
  const ready = (state.phase === 'ready' || locked) && state.blocked !== null;
  return (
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
          {locked ? 'Confirmando…' : state.blocked ? 'Desbloquear' : 'Bloquear'}
        </button>
      )}
      {!ready && state.phase !== 'loading' && state.phase !== 'pending' && (
        <button type="button" onClick={() => void state.inspect()}>
          Comprobar estado
        </button>
      )}
    </div>
  );
}

/** Reads Users before a mutation and preserves Shared's read-only reconciliation
 * after an uncertain write. Dismissal is unavailable only while pending. */
export function UserBlockDialog({
  target,
  close,
  changed,
  restoreFocus,
}: Props) {
  const publish = useActionToasts()?.publish;
  const state = useUserBlock(target.userId);
  const locked = state.phase === 'pending';
  const dialog = useBlockDialog(locked, close, restoreFocus);
  useEffect(() => {
    if (state.phase === 'idle') void state.inspect();
  }, [state.phase, state.inspect]);
  async function confirm() {
    if (state.phase !== 'ready' || state.blocked === null) return;
    const desired = !state.blocked;
    const result = desired ? await state.block() : await state.unblock();
    if (result.confirmed && result.blocked === desired) {
      publish?.(
        desired
          ? 'Usuario bloqueado correctamente.'
          : 'Usuario desbloqueado correctamente.',
      );
      changed?.(desired);
      close();
    }
  }
  return createPortal(
    <dialog
      {...dialog}
      className="user-block-modal"
      aria-modal="true"
      aria-labelledby="user-block-title"
      aria-describedby="user-block-description"
      aria-busy={state.phase === 'loading' || locked}
    >
      <div className="message-confirmation user-block-dialog">
        <UserBlockContent target={target} state={state} />
        <UserBlockActions state={state} close={close} confirm={confirm} />
      </div>
    </dialog>,
    document.body,
  );
}
