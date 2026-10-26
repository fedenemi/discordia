import {
  useActionToasts,
  useCreateCategory,
  type ServerDetail,
  type ServersAdapter,
} from '@discordia/shared';
import { useEffect, useId } from 'react';

type Props = {
  serverId: string;
  adapter: ServersAdapter;
  cancel: () => void;
  created: (category: ServerDetail['categories'][number]) => void;
  onBusyChange?: (busy: boolean) => void;
  autoFocus?: boolean;
};

export function CreateCategoryForm({
  serverId,
  adapter,
  cancel,
  created,
  onBusyChange,
  autoFocus = true,
}: Props) {
  const publish = useActionToasts()?.publish;
  const form = useCreateCategory(
    serverId,
    (category) => {
      publish?.(`Sección ${category.name} creada.`);
      created(category);
    },
    adapter,
  );
  const fieldId = useId();
  useEffect(() => {
    onBusyChange?.(form.busy);
  }, [form.busy, onBusyChange]);
  return (
    <section className="channel-form-card" aria-labelledby={`${fieldId}-title`}>
      <h2 id={`${fieldId}-title`}>Crear una sección</h2>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void form.submit();
        }}
      >
        <CategoryNameField
          form={form}
          autoFocus={autoFocus}
          fieldId={fieldId}
        />
        {form.error && (
          <p className="servers-error" role="alert">
            {form.error}
          </p>
        )}
        <div className="server-form-actions">
          <button type="button" onClick={cancel} disabled={form.busy}>
            Cancelar
          </button>
          <button
            type="submit"
            className="servers-primary"
            disabled={form.busy}
          >
            {form.busy ? 'Creando sección…' : 'Crear sección'}
          </button>
        </div>
      </form>
    </section>
  );
}

function CategoryNameField({
  form,
  autoFocus,
  fieldId,
}: {
  form: ReturnType<typeof useCreateCategory>;
  autoFocus: boolean;
  fieldId: string;
}) {
  return (
    <>
      <label htmlFor={`${fieldId}-name`}>Nombre de la sección</label>
      <input
        id={`${fieldId}-name`}
        autoFocus={autoFocus}
        autoComplete="off"
        value={form.name}
        disabled={form.busy}
        aria-invalid={Boolean(form.nameError)}
        aria-describedby={`${fieldId}-hint ${fieldId}-error`}
        onChange={(event) => form.setName(event.target.value)}
      />
      <p id={`${fieldId}-hint`} className="servers-hint">
        Hasta 100 caracteres.
      </p>
      <p id={`${fieldId}-error`} className="servers-field-error" role="alert">
        {form.nameError}
      </p>
    </>
  );
}
