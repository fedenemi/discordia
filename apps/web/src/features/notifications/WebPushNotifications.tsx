import { useEffect, useRef } from 'react';
import {
  useAuthSession,
  useOptionalDirectSession,
  type DirectSession,
  type PushNotificationsAdapter,
  type PushNotificationTarget,
} from '@discordia/shared';
import type { WebPushConfig } from '../../core/config';
import {
  registerWebPushDevice,
  subscribeWebPushTarget,
  takeWebPushTarget,
  webPushSupported,
} from '../../core/webPush';

/**
 * Open a clicked notice through the existing workspace routes. Pushing the `/home` entry and
 * announcing it as `popstate` is the same path Back/Forward uses, so App leaves the Profile
 * overlay and server navigation applies its usual departed/deleted-server checks. The DM
 * owner selects the author in memory; private IDs never enter the URL.
 */
function openTarget(
  target: PushNotificationTarget,
  direct: DirectSession | null,
) {
  if (target.kind === 'direct_message')
    direct?.select({ userId: target.authorId, name: 'Usuario' });
  const destination =
    target.kind === 'mention'
      ? `server/${target.serverId}/channel/${target.channelId}`
      : 'direct';
  window.history.pushState(null, '', `/home#${destination}`);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

/**
 * Login-scoped Web push effects. When the browser already granted permission, each login
 * silently re-binds this installation to the new session (permission prompts only come from
 * the settings button). Clicked notices wait here until a login exists to open them.
 */
export function WebPushNotifications({
  adapter,
  config,
}: {
  adapter: PushNotificationsAdapter;
  config: WebPushConfig | undefined;
}) {
  const { session, user } = useAuthSession();
  const key =
    session && user
      ? `${session.identity.userId}:${session.identity.sessionId}`
      : '';
  const direct = useOptionalDirectSession();
  const registered = useRef('');
  useEffect(() => {
    if (
      !key ||
      registered.current === key ||
      !config ||
      !webPushSupported() ||
      Notification.permission !== 'granted'
    )
      return;
    registered.current = key;
    void registerWebPushDevice(adapter, config).catch(() => undefined);
  }, [key, adapter, config]);
  useEffect(() => {
    if (!key) return;
    const open = () => {
      const target = takeWebPushTarget();
      if (target) openTarget(target, direct);
    };
    open();
    return subscribeWebPushTarget(open);
  }, [key, direct]);
  return null;
}
