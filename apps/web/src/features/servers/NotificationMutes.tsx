import { useNotificationMutes, type ServerDetail } from '@discordia/shared';

/** Personal notification controls are available to every current member, outside administration. */
export function NotificationMutes({ server }: { server: ServerDetail }) {
  const state = useNotificationMutes(server.id);
  if (!state.available) return null;
  const disabled = state.pending;
  const policy = state.alertState!;
  return (
    <details className="notification-mutes">
      <summary>Notificaciones</summary>
      <label>
        <input
          type="checkbox"
          checked={policy.serverMuted}
          disabled={disabled}
          onChange={(e) => void state.setMuted(undefined, e.target.checked)}
        />
        Silenciar servidor
      </label>
      {server.channels
        .filter((c) => c.kind === 'text')
        .map((channel) => (
          <label key={channel.id}>
            <input
              type="checkbox"
              aria-label={`Silenciar canal ${channel.name}`}
              checked={policy.mutedChannelIds.includes(channel.id)}
              disabled={disabled}
              onChange={(e) =>
                void state.setMuted(channel.id, e.target.checked)
              }
            />
            {channel.name}
          </label>
        ))}
      {policy.serverMuted && (
        <p>El servidor silenciado incluye todos sus canales.</p>
      )}
      {state.pending && <p role="status">Guardando…</p>}
      {state.error && <p role="alert">{state.error}</p>}
    </details>
  );
}
