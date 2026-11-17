import { useEffect, useRef, useSyncExternalStore } from 'react';
import {
  getSessionState,
  subscribeToSession,
  useLiveHistoryRefresh,
  type NotificationHistoryItem,
  type NotificationHistoryModel,
} from '@discordia/shared';
const event = 'discordia-notification-center-seen';
const memory = new Map<string, string>();
type Seen = { at: string; ids: string[] };
const time = (item: NotificationHistoryItem) =>
  `${item.createdAt.slice(0, 19)}.${item.createdAt.slice(19, -1).replace(/^\./, '').padEnd(9, '0')}`;
const id = (item: NotificationHistoryItem) => `${item.kind}:${item.id}`;
function read(key: string) {
  if (!key) return '';
  try {
    return sessionStorage.getItem(key) ?? '';
  } catch {
    return memory.get(key) ?? '';
  }
}
function parse(value: string): Seen | null {
  try {
    const v: unknown = JSON.parse(value);
    if (!v || typeof v !== 'object' || !('at' in v) || !('ids' in v))
      return null;
    if (
      typeof v.at !== 'string' ||
      !Array.isArray(v.ids) ||
      v.ids.some((x) => typeof x !== 'string')
    )
      return null;
    return { at: v.at, ids: v.ids };
  } catch {
    return null;
  }
}
function subscribe(listener: () => void) {
  window.addEventListener(event, listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener(event, listener);
    window.removeEventListener('storage', listener);
  };
}
function markPageSeen(key: string, signature: string) {
  const entries = JSON.parse(signature) as { at: string; id: string }[];
  const prior = parse(read(key));
  const at = entries.reduce(
    (latest, row) => (row.at > latest ? row.at : latest),
    prior?.at ?? '',
  );
  if (!at) return;
  const ids = [
    ...new Set([
      ...(prior?.at === at ? prior.ids : []),
      ...entries.filter((row) => row.at === at).map((row) => row.id),
    ]),
  ];
  const next = JSON.stringify({ at, ids });
  if (next === read(key)) return;
  memory.set(key, next);
  try {
    sessionStorage.setItem(key, next);
  } catch {
    /* Memory retains same-login behavior if storage is unavailable. */
  }
  window.dispatchEvent(new Event(event));
}
/** This browser-login watermark means seen in the center, not message-read.
 * Store only creation position/IDs, never names or message text. Opening an older
 * history page cannot move the watermark backward; equal-time IDs remain distinct.
 */
export function useNotificationSeen(
  model: NotificationHistoryModel,
  viewing = false,
) {
  const { session } = useSyncExternalStore(
    subscribeToSession,
    getSessionState,
    getSessionState,
  );
  const key = session
    ? `discordia:center-seen:${session.identity.userId}:${session.identity.sessionId}`
    : '';
  const raw = useSyncExternalStore(
    subscribe,
    () => read(key),
    () => '',
  );
  const seen = parse(raw);
  const signature = JSON.stringify(
    model.items.map((item) => ({ at: time(item), id: id(item) })),
  );
  useEffect(() => {
    if (!key || !viewing || model.loading || model.error) return;
    markPageSeen(key, signature);
  }, [key, viewing, model.loading, model.error, signature]);
  const next =
    !!key &&
    model.items.some(
      (item) =>
        !seen ||
        time(item) > seen.at ||
        (time(item) === seen.at && !seen.ids.includes(id(item))),
    );
  const retained = useRef({ key, unseen: false });
  if (retained.current.key !== key) retained.current = { key, unseen: false };
  if (!model.loading && !model.error) retained.current.unseen = next;
  return retained.current.unseen;
}

/** Refresh visible history when Notifications announces a new entry and on
 * foreground return, never while a read is pending and never on a timer. Both
 * the badge and center reuse the existing bounded history adapter; no
 * message/read-progress command is sent by this presentation signal.
 */
export function useHistoryRefresh(
  model: NotificationHistoryModel,
  enabled = true,
) {
  useLiveHistoryRefresh(model, enabled);
  useEffect(() => {
    if (!enabled) return;
    const refresh = () => {
      if (!model.loading && document.visibilityState !== 'hidden')
        model.refresh();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [model.loading, model.refresh, enabled]);
}
