import { useEffect } from 'react';
import { useServerMetadataSession } from '@discordia/shared';

/** Visibility owns suspension; focus performs authorized recovery without an HTTP polling timer. */
export function WebServerMetadataLifecycle() {
  const { coordinator } = useServerMetadataSession();
  useEffect(() => {
    const visibility = () => {
      if (document.visibilityState === 'hidden') coordinator?.suspend();
      else coordinator?.resume();
    };
    const focus = () => {
      if (document.visibilityState !== 'hidden') coordinator?.focus();
    };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('focus', focus);
    visibility();
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('focus', focus);
    };
  }, [coordinator]);
  return null;
}
