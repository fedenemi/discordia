import {
  useActionToasts,
  useUpdateChannel,
  type ServerChannel,
  type ServersAdapter,
} from '@discordia/shared';
import { useEffect } from 'react';
import { createPortal } from 'react-dom';

import { useWorkspaceDialog } from '../../components/ui/useWorkspaceDialog';
import './channel-edit.css';
import './channel-form-compact.css';

type Props = Readonly<{
  serverId: string;
  channel: ServerChannel;
  adapter: ServersAdapter;
  cancel: () => void;
  updated: (channel: ServerChannel) => void;
  open?: boolean;
  onClosed?: () => void;
}>;

export function EditChannelForm({
  serverId,
  channel,
  adapter,
  cancel,
  updated,
  open = true,
  onClosed,
}: Props) {
  const publish = useActionToasts()?.publish;
  const form = useUpdateChannel(
    serverId,
    channel,
    (result) => {
      publish?.(`Canal ${result.name} actualizado.`);
      updated(result);
    },
    adapter,
  );
  const { dialog, heading, backdropPress, present } = useWorkspaceDialog(open);
  useEffect(() => {
    if (!present) onClosed?.();
  }, [present, onClosed]);
  const dismiss = () => {
    if (open && !form.busy) cancel();
  };
  // Match Profile's sibling placement so the shared workspace blur includes the rail.
  const host =
    document.querySelector('.servers-shell')?.parentElement ?? document.body;
  return createPortal(
    <dialog
      ref={dialog}
      className="workspace-dialog channel-edit-dialog"
      data-state={open ? 'open' : 'closed'}
      aria-labelledby="edit-channel-title"
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onPointerDown={(event) => {
        backdropPress.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (backdropPress.current && event.target === event.currentTarget)
          dismiss();
      }}
    >
      <section
        className="channel-form-card channel-action-card channel-form-compact"
        aria-labelledby="edit-channel-title"
        inert={!open}
      >
        <header className="management-card-heading">
          <h2 id="edit-channel-title" ref={heading} tabIndex={-1}>
            Editar canal
          </h2>
          <button
            type="button"
            className="channel-edit-close"
            aria-label="Cerrar edición de canal"
            disabled={form.busy}
            onClick={dismiss}
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        </header>
        <form
          className="management-card-body"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void form.submit();
          }}
        >
          <label htmlFor="edit-channel-name">Nombre</label>
          <input
            id="edit-channel-name"
            autoComplete="off"
            value={form.name}
            disabled={form.busy}
            aria-invalid={Boolean(form.nameError)}
            aria-describedby={
              form.nameError ? 'edit-channel-name-error' : undefined
            }
            onChange={(event) => form.setName(event.target.value)}
          />
          {form.nameError && (
            <p
              id="edit-channel-name-error"
              className="servers-field-error"
              role="alert"
            >
              {form.nameError}
            </p>
          )}

          <label htmlFor="edit-channel-topic">Tema (opcional)</label>
          <textarea
            id="edit-channel-topic"
            rows={2}
            value={form.topic}
            disabled={form.busy}
            aria-invalid={Boolean(form.topicError)}
            aria-describedby={
              form.topicError ? 'edit-channel-topic-error' : undefined
            }
            onChange={(event) => form.setTopic(event.target.value)}
          />
          {form.topicError && (
            <p
              id="edit-channel-topic-error"
              className="servers-field-error"
              role="alert"
            >
              {form.topicError}
            </p>
          )}

          {form.error && (
            <p className="servers-error" role="alert">
              {form.error}
            </p>
          )}
          <div className="server-form-actions">
            <button type="button" onClick={dismiss} disabled={form.busy}>
              Cancelar
            </button>
            <button
              type="submit"
              className="servers-primary"
              disabled={form.busy}
            >
              {form.busy ? 'Guardando…' : 'Guardar cambios'}
            </button>
          </div>
        </form>
      </section>
    </dialog>,
    host,
  );
}
