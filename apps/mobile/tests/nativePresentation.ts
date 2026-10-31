import { createElement, type PropsWithChildren } from 'react';
import { vi } from 'vitest';

function host(name: string) {
  return function NativeHost({
    children,
    ...props
  }: PropsWithChildren<Record<string, unknown>>) {
    return createElement(name, props, children);
  };
}

/** Shared native host defaults for feature tests. Each suite can override its
 * observable lifecycle, keyboard, dimensions or focus driver independently. */
export const nativePresentation = {
  View: host('View'),
  Text: host('Text'),
  Pressable: host('Pressable'),
  ScrollView: host('ScrollView'),
  ActivityIndicator: host('ActivityIndicator'),
  KeyboardAvoidingView: host('KeyboardAvoidingView'),
  Modal: ({
    visible = true,
    children,
    ...props
  }: PropsWithChildren<Record<string, unknown>>) =>
    visible ? createElement('Modal', { ...props, visible }, children) : null,
  Platform: { OS: 'android', Version: 36 },
  AppState: {
    currentState: 'active',
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
  },
  StyleSheet: { create: (styles: unknown) => styles, absoluteFill: {} },
  TextInput: host('TextInput'),
  Image: host('Image'),
  Keyboard: { dismiss: vi.fn(), addListener: vi.fn(() => ({ remove: vi.fn() })) },
  Dimensions: {
    get: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
  },
  useWindowDimensions: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
  ToastAndroid: { SHORT: 0, BOTTOM: 80, show: vi.fn(), showWithGravity: vi.fn() },
  AccessibilityInfo: {
    announceForAccessibility: vi.fn(),
    setAccessibilityFocus: vi.fn(),
  },
  findNodeHandle: vi.fn(() => 1),
};
