// apps/web/src/features/servers/server-details/DeleteChannelConfirmation.tsx

import './server-details.css';
import {
  useDeleteChannel,
  type ServerChannel,
  type ServersAdapter,
} from '@discordia/shared';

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
  const form = useDeleteChannel(serverId, channel, deleted, adapter);
  const title =
    channel.kind === 'text'
      ? `¿Eliminar #${channel.name}?`
      : `¿Eliminar el canal de voz ${channel.name}?`;
  return (
    <section
      className="server-delete-confirmation"
      role="dialog"
      aria-labelledby="delete-channel-title"
    >
      <h2 id="delete-channel-title">{title}</h2>
      <p>
        El canal dejará de aparecer enseguida. Su historial se borrará en
        segundo plano y no se podrá recuperar.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void form.submit();
        }}
      >
        <label htmlFor="delete-channel-name">
          Escribí <strong>{channel.name}</strong> para confirmar
        </label>
        <input
          id="delete-channel-name"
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
          <button type="button" onClick={refresh} disabled={form.busy}>
            Actualizar canales
          </button>
          <button type="submit" className="servers-danger" disabled={form.busy}>
            {form.busy ? 'Eliminando canal…' : 'Eliminar canal'}
          </button>
        </div>
      </form>
    </section>
  );
}
