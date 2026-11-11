/*
 * Discordia Web push service worker (push-notifications-v1).
 *
 * Notifications sends Web devices DATA-ONLY FCM messages: `data` holds `title`, `body` and the
 * content-free identifiers. This worker does not load the Firebase SDK. It shows a notice only
 * when no Discordia window is visible, because an open app already keeps its own unread and
 * mention indicators. The message ID is the notification tag, so an at-least-once duplicate
 * replaces the earlier notice instead of stacking. A click focuses an existing window (or opens
 * `/home`) and posts the raw `data` to it; the page validates it with the Shared parser and
 * reuses the normal workspace routes. Nothing here grants access: the app authorizes again.
 *
 * There is no fetch handler or cache, so activating a new version immediately is safe.
 */
const OPEN_MESSAGE = 'discordia.push.open';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('push', (event) => {
  event.waitUntil(showUnlessVisible(readData(event)));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(openApp(event.notification.data));
});

/** FCM delivers `{ data: {...}, from, fcmMessageId, ... }` as the push payload. */
function readData(event) {
  try {
    const payload = event.data ? event.data.json() : undefined;
    const data =
      payload && typeof payload === 'object' ? payload.data : undefined;
    return data && typeof data === 'object' ? data : undefined;
  } catch {
    return undefined;
  }
}

function text(value, fallback) {
  return typeof value === 'string' && value ? value : fallback;
}

async function showUnlessVisible(data) {
  if (!data || (data.type !== 'mention' && data.type !== 'direct_message'))
    return;
  const windows = await self.clients.matchAll({
    type: 'window',
    includeUncontrolled: true,
  });
  if (
    windows.some(
      (client) => client.focused || client.visibilityState === 'visible',
    )
  )
    return;
  const tag = text(data.message_id, '');
  await self.registration.showNotification(text(data.title, 'Discordia'), {
    body: text(data.body, ''),
    data,
    ...(tag ? { tag } : {}),
  });
}

async function openApp(data) {
  const message = { type: OPEN_MESSAGE, data };
  const windows = await self.clients.matchAll({
    type: 'window',
    includeUncontrolled: true,
  });
  const existing = windows[0];
  if (existing) {
    const focused = await existing.focus().catch(() => existing);
    (focused || existing).postMessage(message);
    return;
  }
  const opened = await self.clients.openWindow('/home');
  opened?.postMessage(message);
}
