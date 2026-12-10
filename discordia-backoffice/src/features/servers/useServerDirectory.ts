import { useEffect, useState } from 'react';

import { ApiError } from '../../lib/api/http';
import { listServers, type ServerPage } from './servers';

type PageRequest = { q: string; cursors: (string | null)[] };
type Result = { request: PageRequest; page?: ServerPage; error?: ApiError };

/**
 * Cursor history supports Back without inventing page totals or a frozen snapshot.
 * Each search starts over. Hide old results immediately and abort superseded reads;
 * the signal check also rejects late responses from transports ignoring cancellation.
 */
export function useServerDirectory() {
  const [request, setRequest] = useState<PageRequest>({ q: '', cursors: [null] });
  const [result, setResult] = useState<Result | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void listServers(request.q, request.cursors.at(-1)!, controller.signal).then(
      page => {
        if (!controller.signal.aborted) setResult({ request, page });
      },
      error => {
        if (controller.signal.aborted) return;
        if (!(error instanceof ApiError)) throw error;
        setResult({ request, error });
      },
    );
    return () => controller.abort();
  }, [request]);
  const current = result?.request === request ? result : null;
  return {
    q: request.q,
    page: current?.page,
    error: current?.error,
    loading: !current,
    pageNumber: request.cursors.length,
    search: (q: string) => setRequest({ q: q.trim(), cursors: [null] }),
    retry: () => setRequest({ ...request }),
    restart: () => setRequest(current => ({ q: current.q, cursors: [null] })),
    previous: () => setRequest({ ...request, cursors: request.cursors.slice(0, -1) }),
    next: () => {
      if (current?.page?.nextCursor)
        setRequest({
          ...request,
          cursors: [...request.cursors, current.page.nextCursor],
        });
    },
  };
}
