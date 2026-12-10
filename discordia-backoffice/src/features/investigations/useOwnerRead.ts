import { useCallback, useEffect, useState } from 'react';

export type OwnerRead<T> =
  | { state: 'loading' }
  | { state: 'ready'; value: T }
  | { state: 'error'; error: unknown };

/**
 * Run one owner's dossier read independently of the others. Changing the target or
 * calling reload aborts the previous request and ignores its late result, so a
 * slow answer about one user can never appear on another user's dossier. Reads are
 * repeated only on explicit reload; nothing polls.
 */
export function useOwnerRead<T>(
  load: (target: string, signal: AbortSignal) => Promise<T>,
  target: string,
) {
  const [read, setRead] = useState<{ target: string; result: OwnerRead<T> }>({
    target,
    result: { state: 'loading' },
  });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    load(target, controller.signal).then(
      value => {
        if (current) setRead({ target, result: { state: 'ready', value } });
      },
      error => {
        if (current) setRead({ target, result: { state: 'error', error } });
      },
    );
    return () => {
      current = false;
      controller.abort();
    };
  }, [load, target, attempt]);
  const reload = useCallback(() => {
    setRead({ target, result: { state: 'loading' } });
    setAttempt(value => value + 1);
  }, [target]);
  const result: OwnerRead<T> =
    read.target === target ? read.result : { state: 'loading' };
  return { result, reload };
}
