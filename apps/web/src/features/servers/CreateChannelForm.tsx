import {
  useActionToasts,
  useCreateChannel,
  type ServerChannel,
  type ServersAdapter,
} from '@discordia/shared';
import { useEffect, useId } from 'react';

import './channel-form-compact.css';
import { ChannelTypeSwitch } from './ChannelTypeSwitch';

type Props = Readonly<{
  serverId: string;
  adapter: ServersAdapter;
  cancel?: () => void;
  autoFocus?: boolean;
  categoryId?: string;
  onBusyChange?: (busy: boolean) => void;
  created: (channel: ServerChannel) => void;
}>;

export function CreateChannelForm({
  serverId,
  adapter,
  cancel,
  created,
  autoFocus = true,
  categoryId,
  onBusyChange,
}: Props) {
  const publish = useActionToasts()?.publish;
  const form = useCreateChannel(
    serverId,
    (channel) => {
      publish?.(`Canal ${channel.name} creado.`);
      created(channel);
    },
    adapter,
    categoryId,
  );
  const fieldId = useId();
  useEffect(() => {
    onBusyChange?.(form.busy);
  }, [form.busy, onBusyChange]);
  return (
    <section
      className="channel-form-card channel-form-compact"
      aria-labelledby={`${fieldId}-title`}
    >
      <h2 id={`${fieldId}-title`}>Nuevo canal</h2>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void form.submit();
        }}
      >
        <div className="channel-form-row">
          <div className="channel-form-field">
            <label htmlFor={`${fieldId}-name`}>Nombre</label>
            <input
              id={`${fieldId}-name`}
              autoFocus={autoFocus}
              autoComplete="off"
              value={form.name}
              disabled={form.busy}
              aria-invalid={Boolean(form.nameError)}
              aria-describedby={
                form.nameError ? `${fieldId}-name-error` : undefined
              }
              onChange={(event) => form.setName(event.target.value)}
            />
            {form.nameError && (
              <p
                id={`${fieldId}-name-error`}
                className="servers-field-error"
                role="alert"
              >
                {form.nameError}
              </p>
            )}
          </div>
          <div className="channel-form-field">
            <label htmlFor={`${fieldId}-kind`}>Tipo</label>
            <ChannelTypeSwitch
              id={`${fieldId}-kind`}
              value={form.kind}
              disabled={form.busy}
              onChange={form.setKind}
            />
          </div>
        </div>

        <label htmlFor={`${fieldId}-topic`}>Tema (opcional)</label>
        <textarea
          id={`${fieldId}-topic`}
          rows={2}
          value={form.topic}
          disabled={form.busy}
          aria-invalid={Boolean(form.topicError)}
          aria-describedby={
            form.topicError ? `${fieldId}-topic-error` : undefined
          }
          onChange={(event) => form.setTopic(event.target.value)}
        />
        {form.topicError && (
          <p
            id={`${fieldId}-topic-error`}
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
          {cancel && (
            <button type="button" onClick={cancel} disabled={form.busy}>
              Cancelar
            </button>
          )}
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
