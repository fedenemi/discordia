import { type useModerationReportSubmission } from '@discordia/shared';
import { useLayoutEffect, useRef, type SyntheticEvent } from 'react';
import { createPortal } from 'react-dom';

type State = ReturnType<typeof useModerationReportSubmission>;

export function MessageReportDialog({
  state,
  restoreFocus,
}: {
  state: State;
  restoreFocus: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const restoreFocusRef = useRef(restoreFocus);
  restoreFocusRef.current = restoreFocus;
  const selected = state.selected!;
  useLayoutEffect(() => {
    const element = dialog.current!;
    const overflow = document.body.style.overflow;
    element.showModal();
    document.body.style.overflow = 'hidden';
    element.querySelector<HTMLTextAreaElement>('textarea')?.focus();
    return () => {
      element.close();
      document.body.style.overflow = overflow;
      requestAnimationFrame(() => restoreFocusRef.current());
    };
  }, []);
  function dismiss(event: SyntheticEvent<HTMLDialogElement>) {
    if (event.type === 'cancel' || event.target === event.currentTarget) {
      event.preventDefault();
      if (!state.busy) state.cancel();
    }
  }
  return createPortal(
    <dialog
      ref={dialog}
      className="message-report-modal"
      aria-modal="true"
      aria-labelledby="message-report-title"
      aria-describedby="message-report-description"
      aria-busy={state.busy}
      onCancel={dismiss}
      onPointerDown={dismiss}
    >
      <div className="message-confirmation message-report-dialog">
        <h2 id="message-report-title">Confirmar reporte</h2>
        <p id="message-report-description">
          Reportarás {selected.label}. Los moderadores recibirán los
          identificadores confirmados por el servidor, no una copia local del
          contenido.
        </p>
        <label htmlFor="message-report-reason">Motivo</label>
        <textarea
          id="message-report-reason"
          value={state.reason}
          maxLength={500}
          disabled={state.busy || state.uncertain}
          aria-invalid={Boolean(state.validationError)}
          aria-describedby="message-report-reason-error"
          onChange={(event) => state.setReason(event.target.value)}
        />
        <p
          id="message-report-reason-error"
          role={state.validationError || state.error ? 'alert' : undefined}
        >
          {state.validationError ?? state.error?.message ?? ''}
        </p>
        {state.uncertain && (
          <p role="status">
            El resultado es incierto. No se enviará otra solicitud salvo que
            elijas reintentar este mismo reporte.
          </p>
        )}
        <div className="message-edit-actions">
          <button type="button" disabled={state.busy} onClick={state.cancel}>
            Cerrar
          </button>
          <button
            type="button"
            className="servers-primary"
            disabled={
              state.busy || (!state.uncertain && Boolean(state.validationError))
            }
            onClick={() =>
              void (state.uncertain ? state.retry() : state.submit())
            }
          >
            {state.busy
              ? 'Enviando…'
              : state.uncertain
                ? 'Reintentar el mismo reporte'
                : 'Enviar reporte'}
          </button>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
