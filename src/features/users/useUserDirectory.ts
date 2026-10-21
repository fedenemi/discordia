import { useEffect, useState } from 'react';

import {
  directoryMessage,
  listUsers,
  type UserFilters,
  type UserPage,
} from './directory';

type DirectoryState = {
  page: UserPage | null;
  loading: boolean;
  error: string | null;
};

const loadingPage: DirectoryState = { page: null, loading: true, error: null };

/**
 * Keep just the current server page and the cursors needed to go back. A filter
 * change or confirmed mutation resets the cursor chain because its anchors can
 * stop matching. Reads are snapshots, not a second account-state database.
 */
export function useUserDirectory() {
  const [query, setQuery] = useState({
    filters: { q: '', status: '' } as UserFilters,
    cursors: [null] as (string | null)[],
  });
  const [state, setState] = useState({ ...loadingPage, query });
  // Effects run after render; matching the query hides old rows immediately.
  const currentPage = state.query === query ? state : loadingPage;
  const cursor = query.cursors.at(-1) ?? null;
  useEffect(() => {
    const controller = new AbortController();
    void loadPage(query.filters, cursor, controller, page =>
      setState({ ...page, query }),
    );
    return () => controller.abort();
  }, [query, cursor]);
  return {
    ...currentPage,
    pageNumber: query.cursors.length,
    apply: (filters: UserFilters) => setQuery({ filters, cursors: [null] }),
    restart: () => setQuery({ ...query, cursors: [null] }),
    retry: () => setQuery({ ...query }),
    previous: () => setQuery({ ...query, cursors: query.cursors.slice(0, -1) }),
    next: () => {
      const next = currentPage.page?.next_cursor;
      if (next) setQuery({ ...query, cursors: [...query.cursors, next] });
    },
  };
}

/**
 * Abort on replacement/unmount and ignore even a late successful response. Abort
 * alone cannot guarantee that an already-completed read will not resolve later.
 */
async function loadPage(
  filters: UserFilters,
  cursor: string | null,
  controller: AbortController,
  publish: (state: DirectoryState) => void,
) {
  try {
    const page = await listUsers(filters, cursor, controller.signal);
    if (!controller.signal.aborted) publish({ page, loading: false, error: null });
  } catch (error) {
    if (!controller.signal.aborted)
      publish({ page: null, loading: false, error: directoryMessage(error, cursor) });
  }
}
