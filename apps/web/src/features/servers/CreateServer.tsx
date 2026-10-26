import {
  useActionToasts,
  useCreateServer,
  validateServerIcon,
  validateServerName,
  type ServerIconUpload,
  type ServersAdapter,
  type ServerSummary,
} from '@discordia/shared';
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type RefObject,
} from 'react';

import { useWorkspaceDialog } from '../../components/ui/useWorkspaceDialog';
import { ServerIconImage } from './ServerViews';
import './server-create.css';

type CreationForm = ReturnType<typeof useCreateServer>;
type CreateServerProps = {
  open: boolean;
  onClosed: () => void;
  adapter: ServersAdapter;
  cancel: () => void;
  created: (server: ServerSummary) => void;
};

/** Keep the local image private until submission and release its object URL on
 * replacement or dismissal. The shared form still owns upload validation. */
function useServerIconPreview(icon: CreationForm['icon']) {
  const [preview, setPreview] = useState<string>();
  useEffect(() => {
    if (!icon || icon.kind !== 'web') {
      setPreview(undefined);
      return;
    }
    const url = URL.createObjectURL(icon.data);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [icon]);
  return preview;
}

export function CreateServer({
  open,
  onClosed,
  adapter,
  cancel,
  created,
}: CreateServerProps) {
  const publish = useActionToasts()?.publish;
  const form = useCreateServer((server) => {
    publish?.('Servidor creado correctamente.');
    created(server);
  }, adapter);
  const { dialog, heading, backdropPress, present } = useWorkspaceDialog(open);
  useEffect(() => {
    if (!present) onClosed();
  }, [present, onClosed]);
  const preview = useServerIconPreview(form.icon);
  const dismiss = () => {
    if (open && !form.busy) cancel();
  };
  return (
    <dialog
      ref={dialog}
      className="workspace-dialog server-create-dialog"
      data-state={open ? 'open' : 'closed'}
      aria-labelledby="server-create-title"
      onCancel={(event) => {
        // A canceled file picker must leave the modal and draft intact.
        if (event.target !== event.currentTarget) return;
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
      <section className="server-create-card" inert={!open}>
        <CreationHeader heading={heading} dismiss={dismiss} busy={form.busy} />
        <CreationFields form={form} preview={preview} cancel={dismiss} />
      </section>
    </dialog>
  );
}

function CreationHeader({
  heading,
  dismiss,
  busy,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  dismiss: () => void;
  busy: boolean;
}) {
  return (
    <header className="server-create-header">
      <h1 id="server-create-title" ref={heading} tabIndex={-1}>
        Crear servidor
      </h1>
      <button
        type="button"
        className="server-create-close"
        aria-label="Cerrar creación de servidor"
        onClick={dismiss}
        disabled={busy}
      >
        <svg
          width="24"
          height="24"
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
  );
}

function CreationFields({
  form,
  preview,
  cancel,
}: {
  form: CreationForm;
  preview?: string;
  cancel: () => void;
}) {
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void form.submit();
      }}
    >
      <div className="server-create-identity">
        <ServerIconPicker form={form} preview={preview} />
        <ServerNameField form={form} />
      </div>
      {form.iconError && (
        <p id="server-icon-error" className="server-icon-error" role="alert">
          {form.iconError}
        </p>
      )}
      {form.error && (
        <p className="servers-error" role="alert">
          {form.error}
        </p>
      )}
      <CreationActions form={form} cancel={cancel} />
    </form>
  );
}

function CreationActions({
  form,
  cancel,
}: {
  form: CreationForm;
  cancel: () => void;
}) {
  return (
    <div className="server-form-actions">
      <button type="button" onClick={cancel} disabled={form.busy}>
        Cancelar
      </button>
      <button
        type="submit"
        className="servers-primary"
        disabled={form.busy || Boolean(validateServerName(form.name))}
      >
        {form.busy
          ? 'Creando…'
          : form.uncertain
            ? 'Reintentar creación'
            : 'Crear servidor'}
      </button>
    </div>
  );
}

function selectServerIcon(
  event: ChangeEvent<HTMLInputElement>,
  form: CreationForm,
) {
  const file = event.currentTarget.files?.[0];
  event.currentTarget.value = '';
  if (!file) return;
  const icon: ServerIconUpload = {
    kind: 'web',
    data: file,
    fileName: file.name || 'server-icon',
    mimeType: file.type,
    size: file.size,
  };
  const error = validateServerIcon(icon);
  if (error) form.rejectIconSelection(error);
  else form.setIcon(icon);
}

function ServerIconPicker({
  form,
  preview,
}: {
  form: CreationForm;
  preview?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const disabled = form.busy || form.uncertain;
  return (
    <div className="server-create-image">
      <ServerImageButton
        form={form}
        preview={preview}
        select={() => input.current?.click()}
      />
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        hidden
        aria-label="Seleccionar imagen del servidor"
        onChange={(event) => selectServerIcon(event, form)}
        disabled={disabled}
      />
      {(form.icon || form.iconError) && (
        <button
          type="button"
          className="server-create-remove-image"
          onClick={() => form.setIcon(undefined)}
          disabled={disabled}
        >
          {form.icon ? 'Quitar imagen' : 'Descartar selección'}
        </button>
      )}
    </div>
  );
}

function ServerImageButton({
  form,
  preview,
  select,
}: {
  form: CreationForm;
  preview?: string;
  select: () => void;
}) {
  return (
    <button
      type="button"
      className="server-create-image-picker"
      aria-label={
        form.icon ? 'Cambiar imagen del servidor' : 'Elegir imagen del servidor'
      }
      aria-describedby={form.iconError ? 'server-icon-error' : undefined}
      aria-invalid={Boolean(form.iconError)}
      disabled={form.busy || form.uncertain}
      onClick={select}
    >
      <span className="server-create-image-preview" aria-hidden="true">
        <ServerIconImage
          key={preview ?? form.name}
          src={preview}
          name={form.name}
        />
      </span>
      <span className="server-create-image-pencil" aria-hidden="true">
        <ServerImagePencil />
      </span>
    </button>
  );
}

function ServerImagePencil() {
  return (
    <svg
      width="28"
      height="28"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m16 4 4 4-11 11-5 1 1-5L16 4Z" />
      <path d="m14 6 4 4" />
    </svg>
  );
}

function ServerNameField({ form }: { form: CreationForm }) {
  return (
    <div className="server-create-name">
      <label htmlFor="server-name">Nombre del servidor</label>
      <input
        id="server-name"
        autoComplete="off"
        placeholder="Por ejemplo, La Taberna de Rol"
        value={form.name}
        disabled={form.busy || form.uncertain}
        aria-invalid={Boolean(form.nameError)}
        aria-describedby="server-name-hint server-name-error"
        onChange={(event) => form.setName(event.target.value)}
      />
      <p id="server-name-hint" className="servers-hint">
        Hasta 100 caracteres.
      </p>
      {form.nameError && (
        <p id="server-name-error" className="servers-field-error" role="alert">
          {form.nameError}
        </p>
      )}
    </div>
  );
}
