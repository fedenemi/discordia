import {
  useActionToasts,
  useDeleteChannel,
  type ServerChannel,
  type ServersAdapter,
} from '@discordia/shared';
import { useId } from 'react';

type Props = Readonly<{
  serverId: string;
  channel: ServerChannel;
  adapter: ServersAdapter;
  cancel: () => void;
  deleted: () => void;
  refresh: () => void;
}>;

export function DeleteChannelConfirmation({
  serverId,
  channel,
  adapter,
  cancel,
  deleted,
  refresh,
}: Props) {
  const publish = useActionToasts()?.publish;
  const form = useDeleteChannel(
    serverId,
    channel,
    () => {
      publish?.(
        `Canal ${channel.name} retirado. Su historial se está borrando.`,
      );
      deleted();
    },
    adapter,
  );
  const fieldId = useId();
  const title =
    channel.kind === 'text'
      ? `¿Eliminar #${channel.name}?`
      : `¿Eliminar el canal de voz ${channel.name}?`;
  return (
    <section
      className="server-delete-confirmation channel-action-card"
      role="region"
      aria-labelledby={`${fieldId}-title`}
    >
      <header className="management-card-heading">
        <p className="servers-eyebrow">ELIMINAR CANAL</p>
        <h2 id={`${fieldId}-title`}>{title}</h2>
        <p>
          El canal dejará de aparecer enseguida. Su historial se borrará en
          segundo plano y no se podrá recuperar.
        </p>
      </header>
      <form
        className="management-card-body"
        onSubmit={(event) => {
          event.preventDefault();
          void form.submit();
        }}
      >
        <label htmlFor={`${fieldId}-name`}>
          Escribí <strong>{channel.name}</strong> para confirmar
        </label>
        <input
          id={`${fieldId}-name`}
          autoFocus
          autoComplete="off"
          value={form.confirmation}
          disabled={form.busy}
          onChange={(event) => form.setConfirmation(event.target.value)}
        />
        {form.error && (
          <p className="servers-error" role="alert">
            {form.error}
          </p>
        )}
        <div className="server-delete-actions">
          <button type="button" onClick={cancel} disabled={form.busy}>
            Cancelar
          </button>
          {Boolean(form.error) && (
            <button type="button" onClick={refresh} disabled={form.busy}>
              Reintentar canales
            </button>
          )}
          <button type="submit" className="servers-danger" disabled={form.busy}>
            {form.busy ? 'Eliminando canal…' : 'Eliminar canal'}
          </button>
        </div>
      </form>
    </section>
  );
}
