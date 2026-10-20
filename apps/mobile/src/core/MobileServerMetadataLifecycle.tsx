import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useServerMetadataSession } from '@discordia/shared';

/** Backgrounding closes metadata feeds; a foreground transition reauthorizes retained scopes. */
export function MobileServerMetadataLifecycle() {
  const { coordinator } = useServerMetadataSession();
  useEffect(() => {
    const change = (state: string) => {
      if (state === 'active') coordinator?.resume();
      else coordinator?.suspend();
    };
    change(AppState.currentState);
    const subscription = AppState.addEventListener('change', change);
    return () => subscription.remove();
  }, [coordinator]);
  return null;
}
