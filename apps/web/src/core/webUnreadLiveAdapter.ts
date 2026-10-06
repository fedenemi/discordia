import {
  createGatewayUnreadLiveAdapter,
  type NotificationSessionState,
} from '@discordia/shared';
import { openBrowserSocket } from './webChannelMessagesAdapter';

type FocusOwner = Pick<NotificationSessionState, 'focus'>;

export function createWebUnreadLiveAdapter(apiBaseUrl: string) {
  return createGatewayUnreadLiveAdapter(apiBaseUrl, openBrowserSocket);
}

export function bindWebUnreadLifecycle(owner: FocusOwner) {
  const onVisibility = () => {
    if (document.visibilityState === 'visible') owner.focus();
  };
  const onFocus = () => owner.focus();
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('focus', onFocus);
  return () => {
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('focus', onFocus);
  };
}
