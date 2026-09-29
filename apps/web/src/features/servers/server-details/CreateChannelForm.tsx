// apps/web/src/features/servers/server-details/CreateChannelForm.tsx

import './server-details.css';
import {
  useCreateChannel,
  type ServerChannel,
  type ServersAdapter,
} from '@discordia/shared';

type Props = Readonly<{
  serverId: string;
  adapter: ServersAdapter;
  cancel: () => void;
  created: (channel: ServerChannel) => void;
}>;

export function CreateChannelForm({
  serverId,
  adapter,
  cancel,
  created,
}: Props) {
  const form = useCreateChannel(serverId, created, adapter);
  return (
    <section
      className="channel-form-card"
      aria-labelledby="create-channel-title"
    >
      <div>
        <p className="servers-eyebrow">NUEVO CANAL</p>
        <h2 id="create-channel-title">Crear un canal</h2>
        <p>
          Elegí un canal de texto para conversar o uno de voz para encontrarse.
        </p>
      </div>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void form.submit();
        }}
      >
        <label htmlFor="channel-name">Nombre del canal</label>
        <input
          id="channel-name"
          autoFocus
          autoComplete="off"
          placeholder="Por ejemplo, noticias"
          value={form.name}
          disabled={form.busy}
          aria-invalid={Boolean(form.nameError)}
          aria-describedby="channel-name-hint channel-name-error"
          onChange={(event) => form.setName(event.target.value)}
        />
        <p id="channel-name-hint" className="servers-hint">
          Hasta 100 caracteres. Se guardará en minúsculas.
        </p>
        <p id="channel-name-error" className="servers-field-error" role="alert">
          {form.nameError}
        </p>

        <label htmlFor="channel-kind">Tipo de canal</label>
        <select
          id="channel-kind"
          value={form.kind}
          disabled={form.busy}
          onChange={(event) =>
            form.setKind(event.target.value === 'voice' ? 'voice' : 'text')
          }
        >
          <option value="text">Texto</option>
          <option value="voice">Voz</option>
        </select>

        <label htmlFor="channel-topic">Tema (opcional)</label>
        <textarea
          id="channel-topic"
          rows={3}
          placeholder="Contá para qué se usa este canal"
          value={form.topic}
          disabled={form.busy}
          aria-invalid={Boolean(form.topicError)}
          aria-describedby="channel-topic-hint channel-topic-error"
          onChange={(event) => form.setTopic(event.target.value)}
        />
        <p id="channel-topic-hint" className="servers-hint">
          Hasta 1024 caracteres.
        </p>
        <p
          id="channel-topic-error"
          className="servers-field-error"
          role="alert"
        >
          {form.topicError}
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
            {form.busy ? 'Creando canal…' : 'Crear canal'}
          </button>
        </div>
      </form>
    </section>
  );
}
