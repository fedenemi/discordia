import { useEffect } from 'react';
import { useServerMetadataSession } from '@discordia/shared';

/**
 * Opens the metadata feed for the whole signed-in session. A hidden tab keeps
 * it open, as the session socket does, so nothing is missed while the tab is in
 * the background and showing it again reads nothing.
 */
export function WebServerMetadataLifecycle() {
  const { coordinator } = useServerMetadataSession();
  useEffect(() => {
    coordinator?.resume();
  }, [coordinator]);
  return null;
}
