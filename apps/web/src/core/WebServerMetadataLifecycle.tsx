import { useEffect } from 'react';
import { useServerMetadataSession } from '@discordia/shared';

/**
 * Visibility owns suspension: a hidden tab closes its metadata feed and a
 * visible one reopens it, which re-reads because changes were missed while it
 * was closed. Returning focus to an already visible window reads nothing: the
 * open feed and the session socket deliver changes as they happen.
 */
export function WebServerMetadataLifecycle() {
  const { coordinator } = useServerMetadataSession();
  useEffect(() => {
    const visibility = () => {
      if (document.visibilityState === 'hidden') coordinator?.suspend();
      else coordinator?.resume();
    };
    document.addEventListener('visibilitychange', visibility);
    visibility();
    return () => document.removeEventListener('visibilitychange', visibility);
  }, [coordinator]);
  return null;
}
