import { useEffect } from 'react';
import { AppState } from 'react-native';
import { usePathname } from 'expo-router';
import { refreshProfileSummaries } from '@discordia/shared';

/** Metadata refresh on re-entry/foreground; no polling or presence mutation. */
export function MobileProfileLifecycle() {
  const path = usePathname();
  useEffect(() => {
    refreshProfileSummaries();
  }, [path]);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') refreshProfileSummaries();
    });
    return () => subscription.remove();
  }, []);
  return null;
}
