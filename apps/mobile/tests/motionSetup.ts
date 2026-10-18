import { vi } from 'vitest';

// The native UI thread is unavailable in node. Feature tests keep real component
// ownership and RN host mocks; focused motion tests supply an observable driver.
vi.mock('react-native-reanimated', async () => {
  const { useRef } = await import('react');
  const native = await import('react-native');
  return {
    default: {
      View: native.View,
      createAnimatedComponent: (component: unknown) => component,
    },
    Easing: { bezier: () => 'ease' },
    ReduceMotion: { System: 'system' },
    useReducedMotion: () => false,
    useSharedValue: (value: number) => useRef({ value }).current,
    useAnimatedStyle: (style: () => unknown) => style(),
    cancelAnimation: vi.fn(),
    withTiming: (value: number) => value,
    withDelay: (_delay: number, animation: unknown) => animation,
  };
});
