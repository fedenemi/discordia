import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { AppState } from 'react-native';

/** A covered Expo route stays mounted; observe only while focused and foregrounded. */
export function useVoicePresenceVisibility(enabled: boolean) {
  const focused = useRef(false);
  const [visible, setVisible] = useState(false);
  useFocusEffect(
    useCallback(() => {
      focused.current = enabled;
      setVisible(enabled && AppState?.currentState === 'active');
      return () => {
        focused.current = false;
        setVisible(false);
      };
    }, [enabled]),
  );
  useEffect(() => {
    if (!enabled) return;
    const subscription = AppState.addEventListener('change', state => {
      setVisible(focused.current && state === 'active');
    });
    return () => subscription.remove();
  }, [enabled]);
  return visible;
}
