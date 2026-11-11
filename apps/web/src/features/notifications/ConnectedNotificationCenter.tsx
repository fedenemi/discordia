import { useEffect, useMemo, useState } from 'react';
import {
  createGatewayNotificationHistoryAdapter,
  createGatewayPushNotificationsAdapter,
  useNotificationHistory,
  useOptionalDirectSession,
  type NotificationHistoryItem,
} from '@discordia/shared';
import { loadWebConfig, loadWebPushConfig } from '../../core/config';
import { NotificationCenter } from './NotificationCenter';
import { PushNotificationSettings } from './PushNotificationSettings';

export function NotificationCenterEntry({
  expanded,
  close,
}: {
  expanded: boolean;
  close: () => void;
}) {
  return (
    <button
      type="button"
      className="dm-navigation-entry"
      title="Notificaciones"
      aria-label="Centro de notificaciones"
      onClick={() => {
        close();
        window.location.hash = 'notifications';
      }}
    >
      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        aria-hidden="true"
      >
        <path d="M6 8a6 6 0 0 1 12 0v6l2 3H4l2-3V8Z" />
        <path d="M9 20h6" />
      </svg>
      {expanded && <span>Notificaciones</span>}
    </button>
  );
}

/** The existing navigation/DM owners reauthorize the target; history never becomes a grant. */
export function ConnectedNotificationCenter({
  navigate,
}: {
  navigate: (destination: string) => void;
}) {
  const adapter = useMemo(
    () => createGatewayNotificationHistoryAdapter(loadWebConfig()),
    [],
  );
  const push = useMemo(
    () => ({
      adapter: createGatewayPushNotificationsAdapter(loadWebConfig()),
      config: loadWebPushConfig(),
    }),
    [],
  );
  const [active, setActive] = useState(document.visibilityState !== 'hidden');
  useEffect(() => {
    const visibility = () => setActive(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', visibility);
    return () => document.removeEventListener('visibilitychange', visibility);
  }, []);
  const model = useNotificationHistory(adapter, active);
  const direct = useOptionalDirectSession();
  const open = (item: NotificationHistoryItem) => {
    if (item.kind === 'mention')
      navigate(`server/${item.serverId}/channel/${item.channelId}`);
    else {
      direct?.select({ userId: item.authorId, name: 'Usuario' });
      navigate('direct');
    }
  };
  return (
    <NotificationCenter
      model={model}
      onOpen={open}
      settings={
        <PushNotificationSettings adapter={push.adapter} config={push.config} />
      }
    />
  );
}
