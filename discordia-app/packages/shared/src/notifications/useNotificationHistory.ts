import { useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  getActiveSession,
  getSessionState,
  subscribeToSession,
} from '../auth/activeSession';
import type { SessionIdentity } from '../auth/gatewaySessionClient';
import {
  NotificationHistoryError,
  readHistoryWindow,
  type NotificationHistoryAdapter,
  type NotificationHistoryItem,
  type NotificationHistoryPaging,
} from './notificationHistory';

export type NotificationHistoryModel = Readonly<{
  items: readonly NotificationHistoryItem[];
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  refresh: () => void;
  loadMore: () => void;
}>;

/** A failed or filtered continuing page is never evidence that the user's history is empty. */
export function isNotificationHistoryEmpty(model: NotificationHistoryModel) {
  return (
    !model.loading && !model.error && !model.hasMore && model.items.length === 0
  );
}

/**
 * One route/login owns finite buffers. Replacement is synchronous so even a single render cannot
 * expose its predecessor's rows. Cleanup erases metadata and invalidates completions; a StrictMode
 * remount may start fresh on the same owner without reviving any earlier request or cursor.
 */
class HistoryView {
  private listeners = new Set<() => void>();
  private paging: NotificationHistoryPaging | null = null;
  private controller?: AbortController;
  private serial = 0;
  private mounted = false;
  private active = false;
  private view: NotificationHistoryModel;
  constructor(
    private adapter: NotificationHistoryAdapter,
    private identity?: Pick<SessionIdentity, 'userId' | 'sessionId'>,
  ) {
    this.view = {
      items: [],
      loading: !!identity,
      error: identity ? null : 'session_unavailable',
      hasMore: false,
      refresh: () => {
        void this.read(true);
      },
      loadMore: () => {
        if (!this.view.loading && this.view.hasMore) void this.read(false);
      },
    };
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = () => this.view;
  private update(value: Partial<NotificationHistoryModel>) {
    this.view = { ...this.view, ...value };
    this.listeners.forEach((listener) => listener());
  }
  private current(serial: number, signal: AbortSignal) {
    const identity = getActiveSession()?.identity;
    return (
      this.mounted &&
      this.active &&
      serial === this.serial &&
      !signal.aborted &&
      !!this.identity &&
      identity?.userId === this.identity.userId &&
      identity?.sessionId === this.identity.sessionId
    );
  }
  mount(active: boolean) {
    this.mounted = true;
    this.active = active;
    if (active) void this.read(true);
  }
  unmount() {
    this.mounted = false;
    this.active = false;
    this.serial++;
    this.controller?.abort();
    this.controller = undefined;
    this.paging = null;
    this.update({
      items: [],
      loading: !!this.identity,
      hasMore: false,
      error: null,
    });
  }

  /** Commit copied cursor state only after every source succeeds for this exact immutable login. */
  private async read(reset: boolean) {
    if (!this.mounted || !this.active || !this.identity) return;
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    const serial = ++this.serial;
    if (reset) this.paging = null;
    this.update({
      loading: true,
      error: null,
      ...(reset ? { items: [], hasMore: false } : {}),
    });
    try {
      const result = await readHistoryWindow(
        this.adapter,
        this.paging,
        controller.signal,
      );
      if (!this.current(serial, controller.signal)) return;
      this.paging = result.paging;
      this.update({
        items: result.items.length || reset ? result.items : this.view.items,
        loading: false,
        hasMore: result.hasMore,
      });
    } catch (failure) {
      const current = this.current(serial, controller.signal);
      controller.abort();
      if (current)
        this.update({
          loading: false,
          error:
            failure instanceof NotificationHistoryError
              ? failure.code
              : 'unavailable',
        });
    } finally {
      if (serial === this.serial) this.controller = undefined;
    }
  }
}

/** Synchronous owner replacement prevents one render of another login's private metadata. */
export function useNotificationHistory(
  adapter: NotificationHistoryAdapter,
  active = true,
): NotificationHistoryModel {
  const { session } = useSyncExternalStore(
    subscribeToSession,
    getSessionState,
    getSessionState,
  );
  const user = session?.identity.userId,
    login = session?.identity.sessionId;
  const owner = useMemo(
    () =>
      new HistoryView(
        adapter,
        user && login ? { userId: user, sessionId: login } : undefined,
      ),
    [adapter, user, login],
  );
  useEffect(() => {
    owner.mount(active);
    return () => owner.unmount();
  }, [owner, active]);
  return useSyncExternalStore(owner.subscribe, owner.snapshot, owner.snapshot);
}
