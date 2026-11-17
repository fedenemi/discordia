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
import { useNotificationOrigins } from './useNotificationOrigins';
import { useNotificationSeen, useHistoryRefresh } from './notificationSeen';
import { PushNotificationSettings } from './PushNotificationSettings';

export function NotificationCenterEntry({
  expanded,
  close,
}: {
  expanded: boolean;
  close: () => void;
}) {
  const adapter = useMemo(
    () => createGatewayNotificationHistoryAdapter(loadWebConfig()),
    [],
  );
  const history = useNotificationHistory(adapter);
  useHistoryRefresh(history);
  const unseen = useNotificationSeen(history);
  return (
    <button
      type="button"
      className="dm-navigation-entry notification-center-entry"
      title="Notificaciones"
      aria-label={
        unseen
          ? 'Centro de notificaciones, hay novedades'
          : 'Centro de notificaciones'
      }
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
      {unseen && (
        <span className="notification-center-entry__dot" aria-hidden="true" />
      )}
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
  // Visibility only gates marking entries as seen; the list stays live while hidden.
  const model = useNotificationHistory(adapter, true);
  const direct = useOptionalDirectSession();
  const origins = useNotificationOrigins(model.items);
  // A live refresh replaces the list with its first page, so it waits while the
  // user is reading older entries.
  const [browsingOlder, setBrowsingOlder] = useState(false);
  useHistoryRefresh(model, !browsingOlder);
  const viewModel = {
    ...model,
    refresh: () => {
      setBrowsingOlder(false);
      model.refresh();
    },
    loadMore: () => {
      setBrowsingOlder(true);
      model.loadMore();
    },
  };
  useNotificationSeen(model, active);
  const open = (item: NotificationHistoryItem) => {
    if (item.kind === 'mention')
      navigate(`server/${item.serverId}/channel/${item.channelId}`);
    else {
      direct?.select({
        userId: item.authorId,
        name: origins.get(`direct:${item.id}`) ?? 'Usuario',
      });
      navigate('direct');
    }
  };
  return (
    <NotificationCenter
      model={viewModel}
      origins={origins}
      browsingOlder={browsingOlder}
      onOpen={open}
      settings={
        <PushNotificationSettings adapter={push.adapter} config={push.config} />
      }
    />
  );
}
