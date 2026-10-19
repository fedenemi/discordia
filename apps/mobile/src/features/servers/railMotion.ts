import { useEffect } from 'react';
import {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { motion, useMotionPreference } from '../../components/ui/motion';

/** Animate only presentation transforms; content and native hit targets retain
 * their layout. Live reduced motion cancels the current interpolation. */
export function useRailTransform(
  target: number,
  kind: 'translateX' | 'scale',
  duration: number,
) {
  const reduced = useMotionPreference();
  const value = useSharedValue(target);
  useEffect(() => {
    cancelAnimation(value);
    value.value = reduced
      ? target
      : withTiming(target, { duration, easing: motion.easing });
    return () => cancelAnimation(value);
  }, [target, duration, reduced, value]);
  return useAnimatedStyle(() => ({
    transform:
      kind === 'scale' ? [{ scale: value.value }] : [{ translateX: value.value }],
  }));
}
