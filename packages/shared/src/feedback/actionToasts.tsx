import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

export type ActionToast = {
  id: number;
  message: string;
  tone: 'success' | 'error';
  source?: string;
};
type Toasts = {
  items: ActionToast[];
  publish: (
    message: string,
    tone?: ActionToast['tone'],
    source?: string,
  ) => void;
  dismiss: (id: number) => void;
};
const Context = createContext<Toasts | null>(null);

/** Own feedback above route and modal lifetimes. Only successes expire; errors
 * remain until explicitly dismissed. Callers pass existing safe presentation
 * text, never transport exceptions. Each mounted feedback source publishes only
 * when its message changes, so dismissing it does not replay it on a rerender.
 */
export function ActionToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ActionToast[]>([]);
  const nextId = useRef(0);
  const publish = useCallback(
    (
      message: string,
      tone: ActionToast['tone'] = 'success',
      source?: string,
    ) => {
      if (!message.trim()) return;
      const id = ++nextId.current;
      setItems((current) =>
        source &&
        current.some(
          (item) =>
            item.source === source &&
            item.message === message &&
            item.tone === tone,
        )
          ? current
          : [...current, { id, message, tone, source }],
      );
    },
    [],
  );
  const dismiss = useCallback(
    (id: number) =>
      setItems((current) => current.filter((item) => item.id !== id)),
    [],
  );
  const value = useMemo(
    () => ({ items, publish, dismiss }),
    [items, publish, dismiss],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useActionToasts() {
  return useContext(Context);
}

/** Feedback effects have no unmount cleanup: closing the originating form must
 * not discard an unread error. The source key also makes StrictMode replay
 * deduplicate its notice rather than append a duplicate. New feedback never
 * removes a previous unread error, even when the same form reports it.
 */
export function useActionToastMessage(
  message: string | undefined,
  tone: ActionToast['tone'] = 'error',
) {
  const publish = useActionToasts()?.publish;
  const source = useId();
  useEffect(() => {
    if (message) publish?.(message, tone, source);
  }, [message, tone, source, publish]);
}

/** Observe acknowledgements from a retained operation owner. Initial snapshots
 * and reopening an editor are not new writes and must not replay a success. */
export function useActionToastResult(result: unknown, message: string) {
  const publish = useActionToasts()?.publish;
  const previous = useRef(result);
  useEffect(() => {
    if (result && result !== previous.current) publish?.(message, 'success');
    previous.current = result;
  }, [result, message, publish]);
}

/** Clipboard access is platform-owned and can be denied. A rejected write or
 * native false result must leave the error available and report manual copying
 * instead of claiming success. Copying never dismisses the notification. */
export function useCopyActionError(
  message: string,
  write: (text: string) => Promise<boolean | void>,
  fallback: string,
) {
  const [feedback, setFeedback] = useState('');
  const [pending, setPending] = useState(false);
  async function copy() {
    if (pending) return;
    setPending(true);
    try {
      const copied = await write(message);
      setFeedback(copied === false ? fallback : 'Error copiado');
    } catch {
      setFeedback(fallback);
    } finally {
      setPending(false);
    }
  }
  return { feedback, pending, copy };
}

/** Give brief confirmations at least 3.5 seconds and longer text reading time
 * at roughly 200 words per minute plus a one-second orientation allowance.
 * Instructions that need rereading belong in persistent screen content. */
export function actionToastDuration(message: string) {
  const readingTime = Math.max(
    message.trim().split(/\s+/u).length * 300,
    message.length * 50,
  );
  return Math.max(3500, 1000 + readingTime);
}

/** Only the first queued notice is visible. Its expiry belongs to the retained
 * provider, so modal changes do not restart it and queued successes receive
 * their full reading time. Errors hold the queue until manually dismissed. */
export function useActionToastExpiry() {
  const toasts = useActionToasts();
  const active = toasts?.items[0];
  const dismiss = toasts?.dismiss;
  useEffect(() => {
    if (active?.tone !== 'success') return;
    const timer = setTimeout(
      () => dismiss?.(active.id),
      actionToastDuration(active.message),
    );
    return () => clearTimeout(timer);
  }, [active, dismiss]);
}
