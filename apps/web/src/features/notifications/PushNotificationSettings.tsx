import { useState } from 'react';
import {
  usePushSettings,
  type PushNotificationsAdapter,
} from '@discordia/shared';
import type { WebPushConfig } from '../../core/config';
import { registerWebPushDevice, webPushSupported } from '../../core/webPush';

/**
 * Account-wide "Notificaciones push" switch plus this browser's opt-in.
 *
 * The switch writes Notifications' `push_enabled` for every device of the account. Browser
 * permission is separate and is requested only from the explicit button below, which keeps
 * the prompt inside a user gesture as browsers require. Without Firebase configuration,
 * browser support or the backend routes (`404`) nothing is rendered.
 */
export function PushNotificationSettings({
  adapter,
  config,
}: {
  adapter: PushNotificationsAdapter;
  config: WebPushConfig | undefined;
}) {
  const available = !!config && webPushSupported();
  const settings = usePushSettings(available ? adapter : undefined);
  const [permission, setPermission] = useState<NotificationPermission>(() =>
    available ? Notification.permission : 'denied',
  );
  const [activation, setActivation] = useState<'idle' | 'pending' | 'error'>(
    'idle',
  );
  if (!config || settings.status === 'hidden') return null;

  function activate() {
    if (activation === 'pending' || !config) return;
    setActivation('pending');
    Notification.requestPermission()
      .then(async (result) => {
        setPermission(result);
        if (result === 'granted') await registerWebPushDevice(adapter, config);
        setActivation('idle');
      })
      .catch(() => setActivation('error'));
  }

  return (
    <section className="push-settings" aria-label="Notificaciones push">
      {settings.status === 'loading' && (
        <p role="status">Cargando notificaciones push…</p>
      )}
      {settings.status === 'error' && (
        <div role="alert">
          <p>{settings.error}</p>
          <button type="button" onClick={settings.retry}>
            Reintentar
          </button>
        </div>
      )}
      {settings.status === 'ready' && (
        <>
          <label className="push-settings__switch">
            <input
              type="checkbox"
              role="switch"
              checked={settings.enabled}
              disabled={settings.pending}
              onChange={(event) => settings.setEnabled(event.target.checked)}
            />
            Notificaciones push
          </label>
          <p>
            Avisa menciones y mensajes directos en todos tus dispositivos. Los
            indicadores dentro de Discordia no cambian.
          </p>
          {settings.enabled && permission === 'default' && (
            <button
              type="button"
              onClick={activate}
              disabled={activation === 'pending'}
            >
              Activar en este navegador
            </button>
          )}
          {settings.enabled && permission === 'denied' && (
            <p>
              Este navegador bloqueó las notificaciones de Discordia. Podés
              permitirlas desde la configuración del sitio.
            </p>
          )}
          {activation === 'error' && (
            <p role="alert">
              No pudimos activar las notificaciones en este navegador.
            </p>
          )}
          {settings.pending && <p role="status">Guardando…</p>}
          {settings.error && <p role="alert">{settings.error}</p>}
        </>
      )}
    </section>
  );
}
