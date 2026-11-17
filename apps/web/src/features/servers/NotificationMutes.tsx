import { useNotificationMutes, type ServerDetail } from '@discordia/shared';
import './notification-settings.css';

type Choice = 'all' | 'mentions' | 'none';

/** Personal controls keep server policy and each channel's exception together.
 * Presentation never derives authority: Shared owns acknowledgement and pending
 * state, including the distinction between inheritance and an explicit mode.
 */
export function NotificationMutes({ server }: { server: ServerDetail }) {
  const state = useNotificationMutes(server.id);
  if (!state.available) return null;
  return (
    <section className="notification-settings" aria-label="Tus notificaciones">
      <p className="notification-settings__intro">
        Activar un silencio pausa los avisos. Los indicadores sin leer se
        mantienen.
      </p>
      <ServerNotificationSettings state={state} />
      <ChannelNotificationList server={server} state={state} />
      <div className="notification-settings__footer">
        <div aria-live="polite">
          {state.pending && <p role="status">Guardando…</p>}
          {state.error && <p role="alert">{state.error}</p>}
        </div>
        {/* These settings arrive with the unread snapshot, which follows live
            invalidations; a manual read is offered only after a failure. */}
        {state.error && (
          <button
            type="button"
            disabled={state.pending}
            onClick={state.refresh}
          >
            Reintentar preferencias
          </button>
        )}
      </div>
    </section>
  );
}

type SettingsState = ReturnType<typeof useNotificationMutes>;
function ServerNotificationSettings({ state }: { state: SettingsState }) {
  const policy = state.alertState!;
  return (
    <section
      className="notification-settings__group"
      aria-label="Notificaciones del servidor"
    >
      <div className="notification-settings__heading">
        <h4>En todo el servidor</h4>
        <p>La configuración base para tus canales.</p>
      </div>
      <div className="notification-settings__server-controls">
        <MuteSwitch
          label="Silenciar servidor"
          muted={policy.serverMuted}
          pending={state.pending}
          choose={(value) => void state.setMuted(undefined, value)}
        />
        {state.preferencesAvailable && (
          <PreferenceSelect
            label="Avisos del servidor"
            value={policy.preferences!.server}
            pending={state.pending}
            choose={(mode) => void state.setPreference(undefined, mode)}
          />
        )}
      </div>
      {policy.serverMuted && (
        <p className="notification-settings__notice">
          El servidor silenciado incluye todos sus canales.
        </p>
      )}
    </section>
  );
}
function ChannelNotificationList({
  server,
  state,
}: {
  server: ServerDetail;
  state: SettingsState;
}) {
  const channels = server.channels.filter((channel) => channel.kind === 'text');
  return (
    <section
      className="notification-settings__group"
      aria-label="Notificaciones por canal"
    >
      <div className="notification-settings__heading">
        <h4>Por canal</h4>
        <p>Usá la opción del servidor o elegí una excepción.</p>
      </div>
      {channels.length ? (
        <ul className="notification-settings__channels">
          {channels.map((channel) => (
            <ChannelNotificationSettings
              key={channel.id}
              channel={channel}
              state={state}
            />
          ))}
        </ul>
      ) : (
        <p className="notification-settings__empty">
          Todavía no hay canales de texto.
        </p>
      )}
    </section>
  );
}
function ChannelNotificationSettings({
  channel,
  state,
}: {
  channel: ServerDetail['channels'][number];
  state: SettingsState;
}) {
  const policy = state.alertState!;
  return (
    <li className="notification-settings__channel" key={channel.id}>
      <div className="notification-settings__channel-name">
        <span aria-hidden="true">#</span>
        <strong>{channel.name}</strong>
      </div>
      <div className="notification-settings__channel-controls">
        {state.preferencesAvailable && (
          <PreferenceSelect
            label={`Avisos del canal ${channel.name}`}
            value={policy.preferences!.channels[channel.id] ?? 'inherit'}
            inherit
            pending={state.pending}
            choose={(mode) => void state.setPreference(channel.id, mode)}
          />
        )}
        <MuteSwitch
          label={`Silenciar canal ${channel.name}`}
          caption="Silenciar"
          muted={policy.mutedChannelIds.includes(channel.id)}
          pending={state.pending}
          choose={(value) => void state.setMuted(channel.id, value)}
        />
      </div>
    </li>
  );
}

function MuteSwitch({
  label,
  caption,
  muted,
  pending,
  choose,
}: {
  label: string;
  caption?: string;
  muted: boolean;
  pending: boolean;
  choose: (value: boolean) => void;
}) {
  return (
    <label className="notification-settings__mute">
      <span>
        <strong>{caption ?? label}</strong>
        <small>{muted ? 'Activado' : 'Desactivado'}</small>
      </span>
      <input
        type="checkbox"
        role="switch"
        aria-label={label}
        checked={muted}
        disabled={pending}
        onChange={(event) => choose(event.target.checked)}
      />
    </label>
  );
}

function PreferenceSelect({
  label,
  value,
  inherit,
  pending,
  choose,
}: {
  label: string;
  value: Choice | 'inherit';
  inherit?: boolean;
  pending: boolean;
  choose: (mode: Choice | null) => void;
}) {
  return (
    <label className="notification-settings__preference">
      <span>{inherit ? 'Recibir avisos' : label}</span>
      <select
        aria-label={label}
        value={value}
        disabled={pending}
        onChange={(event) =>
          choose(
            event.target.value === 'inherit'
              ? null
              : (event.target.value as Choice),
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
