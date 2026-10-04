// apps/web/src/features/servers/server-details/EditChannelForm.tsx

import './server-details.css';
import {
  useUpdateChannel,
  type ServerChannel,
  type ServersAdapter,
} from '@discordia/shared';

type Props = Readonly<{
  serverId: string;
  channel: ServerChannel;
  adapter: ServersAdapter;
  cancel: () => void;
  updated: (channel: ServerChannel) => void;
}>;

export function EditChannelForm({
  serverId,
  channel,
  adapter,
  cancel,
  updated,
}: Props) {
  const form = useUpdateChannel(serverId, channel, updated, adapter);
  return (
    <section className="channel-form-card" aria-labelledby="edit-channel-title">
      <div>
        <p className="servers-eyebrow">EDITAR CANAL</p>
        <h2 id="edit-channel-title">Editar {channel.name}</h2>
        <p>Modificá el nombre o el tema de este canal.</p>
      </div>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void form.submit();
        }}
      >
        <label htmlFor="edit-channel-name">Nombre del canal</label>
        <input
          id="edit-channel-name"
          autoFocus
          autoComplete="off"
          value={form.name}
          disabled={form.busy}
          aria-invalid={Boolean(form.nameError)}
          aria-describedby="edit-channel-name-hint edit-channel-name-error"
          onChange={(event) => form.setName(event.target.value)}
        />
        <p id="edit-channel-name-hint" className="servers-hint">
          Hasta 100 caracteres. Se guardará en minúsculas.
        </p>
        <p
          id="edit-channel-name-error"
          className="servers-field-error"
          role="alert"
        >
          {form.nameError}
        </p>

        <label htmlFor="edit-channel-topic">Tema (opcional)</label>
        <textarea
          id="edit-channel-topic"
          rows={3}
          placeholder="Contá para qué se usa este canal"
          value={form.topic}
          disabled={form.busy}
          aria-invalid={Boolean(form.topicError)}
          aria-describedby="edit-channel-topic-hint edit-channel-topic-error"
          onChange={(event) => form.setTopic(event.target.value)}
        />
        <p id="edit-channel-topic-hint" className="servers-hint">
          Hasta 1024 caracteres.
        </p>
        <p
          id="edit-channel-topic-error"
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
            {form.busy ? 'Guardando…' : 'Guardar cambios'}
          </button>
        </div>
      </form>
    </section>
  );
}
