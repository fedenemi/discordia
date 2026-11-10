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
      {state.preferencesAvailable && (
        <PreferenceControls server={server} state={state} />
      )}
      {policy.serverMuted && (
        <p>El servidor silenciado incluye todos sus canales.</p>
      )}
      {state.pending && <p role="status">Guardando…</p>}
      {state.error && <p role="alert">{state.error}</p>}
    </details>
  );
}

/** Explicit channel inheritance is distinct from selecting the same mode as the server. */
function PreferenceControls({
  server,
  state,
}: {
  server: ServerDetail;
  state: ReturnType<typeof useNotificationMutes>;
}) {
  const policy = state.alertState!.preferences!;
  const rows = [
    { id: undefined as string | undefined, label: 'Avisos del servidor' },
    ...server.channels
      .filter((c) => c.kind === 'text')
      .map((c) => ({ id: c.id, label: `Avisos del canal ${c.name}` })),
  ];
  return (
    <fieldset disabled={state.pending}>
      <legend>Qué actividad avisar</legend>
      {rows.map((row) => (
        <PreferenceSelect
          key={row.id ?? 'server'}
          label={row.label}
          value={
            row.id ? (policy.channels[row.id] ?? 'inherit') : policy.server
          }
          inherit={!!row.id}
          choose={(mode) => void state.setPreference(row.id, mode)}
        />
      ))}
      <p>
        Silenciar pausa todos los avisos. Los indicadores sin leer se mantienen.
      </p>
    </fieldset>
  );
}

type Choice = 'all' | 'mentions' | 'none';
type SelectProps = {
  label: string;
  value: Choice | 'inherit';
  inherit: boolean;
  choose: (mode: Choice | null) => void;
};
function PreferenceSelect({ label, value, inherit, choose }: SelectProps) {
  return (
    <label>
      {label}
      <select
        aria-label={label}
        value={value}
        onChange={(e) =>
          choose(
            e.target.value === 'inherit' ? null : (e.target.value as Choice),
          )
        }
      >
        {inherit && <option value="inherit">Usar opción del servidor</option>}
        <option value="all">Todos los mensajes</option>
        <option value="mentions">Solo menciones</option>
        <option value="none">Ninguno</option>
      </select>
    </label>
  );
}
