// apps/web/src/features/servers/my-servers/CreateServer.tsx

import './my-servers.css';
import {
  ServerDetail,
  ServersAdapter,
  useCreateServer,
} from '@discordia/shared';
import { ServerNameField } from './ServerNameField';

type AdapterProps = { adapter: ServersAdapter };

export function CreateServer({
  adapter,
  cancel,
  created,
}: AdapterProps & {
  cancel: () => void;
  created: (server: ServerDetail) => void;
}) {
  const form = useCreateServer(created, adapter);
  return (
    <section className="server-form-card">
      <button className="servers-back" onClick={cancel} disabled={form.busy}>
        ← Mis servidores
      </button>
      <p className="servers-eyebrow">UN NUEVO ESPACIO</p>
      <h1>Crear servidor</h1>
      <p>Reuní a tu comunidad. Empezá con un canal de texto y uno de voz.</p>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void form.submit();
        }}
      >
        <ServerNameField form={form} />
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
            {form.busy ? 'Creando…' : 'Crear servidor'}
          </button>
        </div>
      </form>
    </section>
  );
}
