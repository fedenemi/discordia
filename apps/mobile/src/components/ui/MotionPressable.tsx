import { useEffect, useState, type ComponentPropsWithRef } from 'react';
import { Pressable } from 'react-native';
import Animated, {
  cancelAnimation,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { motion, useMotionPreference } from './motion';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

function useControlFeedback(pressed: boolean, hovered: boolean, disabled?: boolean) {
  const reduced = useMotionPreference();
  const scale = useSharedValue(1);
  useEffect(() => {
    cancelAnimation(scale);
    const target = disabled || reduced ? 1 : pressed ? 0.975 : hovered ? 1.015 : 1;
    scale.value = reduced
      ? target
      : withTiming(target, {
          duration: motion.feedback,
          easing: motion.easing,
          reduceMotion: ReduceMotion.System,
        });
    return () => cancelAnimation(scale);
  }, [disabled, hovered, pressed, reduced, scale]);
  return useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
}

/** Preserve Pressable events, disabled semantics, style callbacks and hit targets. */
export function MotionPressable({
  style,
  disabled,
  ...props
}: ComponentPropsWithRef<typeof Pressable>) {
  const [pressed, setPressed] = useState(false);
  const [hovered, setHovered] = useState(false);
  const feedback = useControlFeedback(pressed, hovered, Boolean(disabled));
  return (
    <AnimatedPressable
      {...props}
      disabled={disabled}
      onPressIn={event => {
        setPressed(true);
        props.onPressIn?.(event);
      }}
      onPressOut={event => {
        setPressed(false);
        props.onPressOut?.(event);
      }}
      onHoverIn={event => {
        setHovered(true);
        props.onHoverIn?.(event);
      }}
      onHoverOut={event => {
        setHovered(false);
        props.onHoverOut?.(event);
      }}
      style={[
        typeof style === 'function'
          ? style({ pressed, hovered } as Parameters<typeof style>[0])
          : style,
        feedback,
      ]}
    />
  );
}
