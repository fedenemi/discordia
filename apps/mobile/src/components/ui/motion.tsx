import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { AccessibilityInfo } from 'react-native';
import { Easing, useReducedMotion } from 'react-native-reanimated';

export const motion = {
  feedback: 160,
  entrance: 300,
  easing: Easing.bezier(0.2, 0.8, 0.2, 1),
};
const ReducedMotion = createContext(false);

/** Subscribe once; changing the OS preference also stops mounted animations. */
export function MotionPreference({ children }: { children: ReactNode }) {
  const initial = useReducedMotion();
  const [reduced, setReduced] = useState(initial);
  useEffect(() => {
    const listener = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      setReduced,
    );
    return () => listener.remove();
  }, []);
  return <ReducedMotion.Provider value={reduced}>{children}</ReducedMotion.Provider>;
}

export function useMotionPreference() {
  return useContext(ReducedMotion);
}
