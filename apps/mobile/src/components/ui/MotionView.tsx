import { useEffect } from 'react';
import type { ViewProps } from 'react-native';
import Animated, {
  cancelAnimation,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  withDelay,
} from 'react-native-reanimated';
import { motion, useMotionPreference } from './motion';

type Props = ViewProps & {
  active?: boolean;
  replayKey?: string;
  distance?: number;
  start?: boolean;
  delay?: number;
  duration?: number;
  scaleFrom?: number;
};

/** Animate presentation without rekeying children or delaying hidden/access checks. */
export function MotionView({
  active = true,
  replayKey,
  distance = 12,
  start = true,
  delay = 0,
  duration = motion.entrance,
  scaleFrom = 1,
  style,
  ...props
}: Props) {
  const reduced = useMotionPreference();
  const progress = useSharedValue(reduced || !active ? 1 : 0);
  useEffect(() => {
    cancelAnimation(progress);
    if (reduced || !active) {
      progress.value = 1;
      return;
    }
    progress.value = 0;
    if (!start) return;
    const arrival = withTiming(1, {
      duration,
      easing: motion.easing,
      reduceMotion: ReduceMotion.System,
    });
    progress.value = delay ? withDelay(delay, arrival, ReduceMotion.System) : arrival;
    return () => cancelAnimation(progress);
  }, [active, progress, reduced, replayKey, start, delay, duration]);
  const entrance = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [
      { translateY: (1 - progress.value) * distance },
      { scale: scaleFrom + progress.value * (1 - scaleFrom) },
    ],
  }));
  return <Animated.View {...props} style={[style, entrance]} />;
}
