import {
  useCreateChannel,
  useCreateServer,
  useServerList,
  useServerDetail,
  serverInitials,
  type ServerDetail,
  type ServersAdapter,
} from '@discordia/shared';

type AdapterProps = { adapter: ServersAdapter };

function ReadFeedback({
  loading,
  error,
  retry,
}: {
  loading: boolean;
  error: string;
  retry: () => void;
}) {
  return (
    <>
      {loading && (
        <p role="status" className="servers-feedback">
          Cargando servidores y canales…
        </p>
      )}
      {error && (
        <div className="servers-error" role="alert">
          <p>{error}</p>
          <button onClick={retry}>Reintentar</button>
        </div>
      )}
    </>
  );
}

export function ServerList({
  adapter,
  create,
  open,
}: AdapterProps & { create: () => void; open: (id: string) => void }) {
  const state = useServerList(adapter);
  return (
    <>
      <header className="servers-heading">
        <div>
          <p className="servers-eyebrow">TU COMUNIDAD</p>
          <h1>Mis servidores</h1>
          <p>Un lugar para encontrarte con tu gente.</p>
        </div>
        <button className="servers-primary" onClick={create}>
          ＋ Crear servidor
        </button>
      </header>
      <ReadFeedback {...state} />
      {state.data?.length === 0 && !state.loading && (
        <section className="servers-empty">
          <span className="servers-empty-icon" aria-hidden="true">
            ▦
          </span>
          <h2>Tu comunidad empieza acá</h2>
          <p>
            Todavía no tenés servidores. Creá el primero y dale un lugar a tus
            conversaciones.
          </p>
          <button className="servers-primary" onClick={create}>
            Crear mi primer servidor
          </button>
        </section>
      )}
      <div className="servers-grid">
        {state.data?.map((server) => (
          <ServerCard key={server.id} server={server} open={open} />
        ))}
      </div>
    </>
  );
}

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

export function ServerDetails({
  id,
  adapter,
  back,
  createChannel,
}: AdapterProps & {
  id: string;
  back: () => void;
  createChannel: () => void;
}) {
  const state = useServerDetail(id, adapter);
  return (
    <>
      <button className="servers-back" onClick={back}>
        ← Mis servidores
      </button>
      <ReadFeedback {...state} />
      {state.data && (
        <section className="server-detail">
          <header className="servers-heading">
            <div>
              <p className="servers-eyebrow">TU SERVIDOR</p>
              <h1>{state.data.name}</h1>
              <p>Estos son los canales de tu comunidad.</p>
            </div>
            <span className="server-icon-preview" aria-hidden="true">
              {serverInitials(state.data.name)}
            </span>
          </header>
          <div className="server-management">
            <div>
              <h2>Administrar canales</h2>
              <p>
                Creá canales de texto o voz para ordenar las conversaciones.
              </p>
            </div>
            <button
              className="servers-primary"
              onClick={createChannel}
              disabled={!state.data.canCreateChannels}
            >
              ＋ Crear canal
            </button>
          </div>
          {!state.data.canCreateChannels && (
            <p className="servers-permission-note" role="status">
              No tenés permisos de administración para crear canales.
            </p>
          )}
          <ChannelGroups server={state.data} />
          <p className="servers-hint">
            El chat y las llamadas estarán disponibles próximamente.
          </p>
        </section>
      )}
    </>
  );
}

export function CreateChannel({
  id,
  adapter,
  cancel,
  created,
}: AdapterProps & {
  id: string;
  cancel: () => void;
  created: () => void;
}) {
  const server = useServerDetail(id, adapter);
  const form = useCreateChannel(id, created, adapter);
  return (
    <section className="server-form-card">
      <button className="servers-back" onClick={cancel} disabled={form.busy}>
        ← Volver al servidor
      </button>
      <ReadFeedback {...server} />
      {server.data && !server.data.canCreateChannels && (
        <div className="servers-error" role="alert">
          <h1>No podés crear canales</h1>
          <p>No tenés permisos de administración en este servidor.</p>
        </div>
      )}
      {server.data?.canCreateChannels && (
        <>
          <p className="servers-eyebrow">ORGANIZÁ TU COMUNIDAD</p>
          <h1>Crear canal</h1>
          <p>Sumá un espacio de texto o voz a {server.data.name}.</p>
          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void form.submit();
            }}
          >
            <fieldset disabled={form.busy}>
              <legend>Tipo de canal</legend>
              {(['text', 'voice'] as const).map((kind) => (
                <label className="channel-kind-option" key={kind}>
                  <input
                    type="radio"
                    name="channel-kind"
                    value={kind}
                    checked={form.kind === kind}
                    onChange={() => form.setKind(kind)}
                  />
                  <span>
                    <strong>{kind === 'text' ? '# Texto' : '◖◗ Voz'}</strong>
                    <small>
                      {kind === 'text'
                        ? 'Mensajes escritos para un tema.'
                        : 'Conversaciones de voz en vivo.'}
                    </small>
                  </span>
                </label>
              ))}
            </fieldset>
            <label htmlFor="channel-name">Nombre del canal</label>
            <input
              id="channel-name"
              autoFocus
              autoComplete="off"
              placeholder="Por ejemplo, novedades"
              value={form.name}
              disabled={form.busy}
              aria-invalid={Boolean(form.nameError)}
              aria-describedby="channel-name-hint channel-name-error"
              onChange={(event) => form.setName(event.target.value)}
            />
            <p id="channel-name-hint" className="servers-hint">
              Hasta 100 caracteres. El nombre se guardará en minúsculas.
            </p>
            <p
              id="channel-name-error"
              className="servers-field-error"
              role="alert"
            >
              {form.nameError}
            </p>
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
                {form.busy ? 'Creando…' : 'Crear canal'}
              </button>
            </div>
          </form>
        </>
      )}
    </section>
  );
}

function ServerCard({
  server,
  open,
}: {
  server: ServerDetail | { id: string; name: string };
  open: (id: string) => void;
}) {
  return (
    <article className="server-card">
      <div className="server-cover" aria-hidden="true">
        <span>{serverInitials(server.name)}</span>
      </div>
      <div className="server-card-body">
        <h2>{server.name}</h2>
        <p>Tu espacio de texto y voz</p>
        <button
          onClick={() => open(server.id)}
          aria-label={`Abrir ${server.name}`}
        >
          Abrir servidor <span aria-hidden="true">→</span>
        </button>
      </div>
    </article>
  );
}

function ServerNameField({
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

function ChannelGroups({ server }: { server: ServerDetail }) {
  return (
    <div className="server-channel-groups">
      {(['text', 'voice'] as const).map((kind) => (
        <section key={kind}>
          <h2>{kind === 'text' ? 'Canales de texto' : 'Canales de voz'}</h2>
          <ul>
            {server.channels
              .filter((channel) => channel.kind === kind)
              .map((channel) => (
                <li key={channel.id}>
                  <span aria-hidden="true">{kind === 'text' ? '#' : '◖◗'}</span>
                  <strong>{channel.name}</strong>
                </li>
              ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
