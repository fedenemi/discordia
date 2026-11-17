import { useLiveRefresh } from '../live/LiveGatewayProvider';
import type { NotificationHistoryModel } from './useNotificationHistory';

/** Event that Notifications sends to a user's sessions when their history gains an entry. */
export const NOTIFICATION_HISTORY_CHANGED = 'notification.history.changed';

/**
 * Read the first history page again when Notifications announces a new entry,
 * or when the session socket asks for a re-read after reconnecting. The event
 * carries no entry, so the read goes through the normal authorized endpoint.
 * Pass `enabled = false` while the user is browsing older pages: a refresh
 * replaces the list with the first page and would lose their place. A read
 * already in flight is left alone; it was started after the entry it will show.
 */
export function useLiveHistoryRefresh(
  model: Pick<NotificationHistoryModel, 'loading' | 'refresh'>,
  enabled = true,
): void {
  useLiveRefresh([NOTIFICATION_HISTORY_CHANGED], () => {
    if (enabled && !model.loading) model.refresh();
  });
}
