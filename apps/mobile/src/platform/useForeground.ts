import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

/**
 * Whether the app is on screen. Polling and live subscriptions pause in the
 * background, where Android may drop sockets and nobody is reading the result.
 */
export function useForeground(): boolean {
  const [active, setActive] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state =>
      setActive(state === 'active'),
    );
    return () => subscription.remove();
  }, []);
  return active;
}
