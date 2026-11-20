/*
 * Discordia Web push service worker (push-notifications-v1).
 *
 * Notifications sends Web devices DATA-ONLY FCM messages: `data` holds `title`, `body` and the
 * content-free identifiers. This worker does not load the Firebase SDK. It shows a notice only
 * when no Discordia window is visible, because an open app already keeps its own unread and
 * mention indicators and shows an incoming call itself. The message ID is the notification tag,
 * so an at-least-once duplicate replaces the earlier notice instead of stacking. A click focuses
 * an existing window (or opens `/home`) and posts the raw `data` to it; the page validates it
 * with the Shared parser and reuses the normal workspace routes. Nothing here grants access: the
 * app authorizes again.
 *
 * A ringing private call (`type=call`) uses the call ID as tag and stays on screen until the
 * user acts or `type=call_ended` arrives. That second message closes the ringing notice; when the
 * call was missed it leaves "Llamada perdida" in its place, and when the user answered or
 * rejected on another device it leaves nothing. The worker cannot accept or reject a call: the
 * click only opens the app, where the call session shows the controls while the call still rings.
 *
 * There is no fetch handler or cache, so activating a new version immediately is safe.
 */
const OPEN_MESSAGE = 'discordia.push.open';
const SHOWN_TYPES = ['mention', 'direct_message', 'call'];
/** Outcomes the callee did not decide; every other outcome was handled on a device. */
const MISSED_OUTCOMES = [
  'cancelled',
  'no_answer',
  'disconnected',
  'transport_unavailable',
];

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('push', (event) => {
  event.waitUntil(handlePush(readData(event)));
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

function appWindows() {
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true });
}

async function appVisible() {
  const windows = await appWindows();
  return windows.some(
    (client) => client.focused || client.visibilityState === 'visible',
  );
}

async function handlePush(data) {
  if (!data) return;
  if (data.type === 'call_ended') return endCall(data);
  if (!SHOWN_TYPES.includes(data.type) || (await appVisible())) return;
  const call = data.type === 'call';
  const tag = text(call ? data.call_id : data.message_id, '');
  await self.registration.showNotification(text(data.title, 'Discordia'), {
    body: text(data.body, ''),
    data,
    ...(tag ? { tag } : {}),
    // A ring must not fade like an ordinary notice, and a repeated ring must alert again.
    ...(call && tag ? { requireInteraction: true, renotify: true } : {}),
  });
}

/** Stop the ring of this call, leaving a notice only for a call nobody handled. */
async function endCall(data) {
  const tag = text(data.call_id, '');
  if (!tag) return;
  const ringing = await self.registration.getNotifications({ tag });
  ringing.forEach((notification) => notification.close());
  if (!MISSED_OUTCOMES.includes(data.outcome) || (await appVisible())) return;
  await self.registration.showNotification(text(data.title, 'Discordia'), {
    body: text(data.body, ''),
    data,
    tag,
  });
}

async function openApp(data) {
  const message = { type: OPEN_MESSAGE, data };
  const windows = await appWindows();
  const existing = windows[0];
  if (existing) {
    const focused = await existing.focus().catch(() => existing);
    (focused || existing).postMessage(message);
    return;
  }
  const opened = await self.clients.openWindow('/home');
  opened?.postMessage(message);
}
