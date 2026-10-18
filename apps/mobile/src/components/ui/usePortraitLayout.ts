import { useSyncExternalStore } from 'react';
import { Dimensions } from 'react-native';

function subscribe(change: () => void) {
  const listener = Dimensions.addEventListener('change', change);
  return () => listener.remove();
}

function isPortrait() {
  const screen = Dimensions.get('screen');
  return screen.height >= screen.width;
}

/** Use the physical orientation so opening the keyboard cannot switch navigation
 * or turn an existing centered form into a bottom sheet. Window width still
 * determines available space inside each presentation. */
export function usePortraitLayout() {
  return useSyncExternalStore(subscribe, isPortrait, isPortrait);
}
