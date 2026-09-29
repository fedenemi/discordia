// apps/web/src/features/servers/my-servers/ServerNameField.tsx

import { serverInitials, useCreateServer } from '@discordia/shared';

import './my-servers.css';
export function ServerNameField({
  form,
}: {
  form: ReturnType<typeof useCreateServer>;
}) {
  return (
    <>
      {' '}
      <div className="server-icon-preview" aria-hidden="true">
        {serverInitials(form.name) || 'DS'}
      </div>
      <p className="servers-hint">
        Ícono de ejemplo. Por ahora se usan las iniciales del nombre.
      </p>
      <label htmlFor="server-name">Nombre del servidor</label>
      <input
        id="server-name"
        autoFocus
        autoComplete="off"
        placeholder="Por ejemplo, La Taberna de Rol"
        value={form.name}
        disabled={form.busy}
        aria-invalid={Boolean(form.nameError)}
        aria-describedby="server-name-hint server-name-error"
        onChange={(event) => form.setName(event.target.value)}
      />
      <p id="server-name-hint" className="servers-hint">
        Hasta 100 caracteres.
      </p>
      <p id="server-name-error" className="servers-field-error" role="alert">
        {form.nameError}
      </p>{' '}
    </>
  );
}
