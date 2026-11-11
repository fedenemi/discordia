import { vi } from 'vitest';

// Presentation tests do not execute Expo's native router runtime.
vi.mock('expo-router', () => ({
  router: { replace: vi.fn() },
  useFocusEffect: vi.fn(),
}));

vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn(async () => true) }));

// Native modules reached through the notification center's push settings. Build-time
// Expo config leaves push unconfigured unless a suite opts in; suites may still override.
vi.mock('expo-constants', () => ({ default: { expoConfig: { extra: {} } } }));
vi.mock('expo-crypto', () => ({ randomUUID: () => globalThis.crypto.randomUUID() }));

vi.mock('expo-secure-store', () => ({
  getItemAsync: vi.fn(async () => null),
  setItemAsync: vi.fn(async () => {}),
  deleteItemAsync: vi.fn(async () => {}),
}));

vi.mock('react-native', async () => ({
  ...(await import('./nativePresentation')).nativePresentation,
}));

vi.mock('react-native-safe-area-context', () => ({
  SafeAreaView: 'SafeAreaView',
  SafeAreaProvider: 'SafeAreaProvider',
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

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
