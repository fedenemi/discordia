import { useCallback, useEffect, useRef } from 'react';
import { useFocusEffect } from 'expo-router';

/** Data hooks already read on mount. Refresh only on a later route focus, using
 * the latest callback without treating its identity as another focus event.
 * The profile hook returns an inline retry, so depending on that function would
 * repeatedly refetch an already-focused account rather than wait for navigation. */
export function useRefreshAfterFirstFocus(refresh: () => void) {
  const focusedOnce = useRef(false);
  const latest = useRef(refresh);
  useEffect(() => {
    latest.current = refresh;
  }, [refresh]);
  useFocusEffect(
    useCallback(() => {
      if (focusedOnce.current) latest.current();
      else focusedOnce.current = true;
    }, []),
  );
}
