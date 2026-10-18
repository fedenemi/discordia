import {
  act,
  createElement,
  forwardRef,
  useImperativeHandle,
  type PropsWithChildren,
  type ReactNode,
} from 'react';
import { createRoot, type TestInstance } from 'test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { KeyboardAwareScrollView } from './KeyboardAwareScrollView';
import { MobileBottomNavigation } from './MobileBottomNavigation';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const keyboardListeners = vi.hoisted(() => new Map<string, () => void>());
const scrollToKeyboard = vi.hoisted(() => vi.fn());

vi.mock('react-native', async () => {
  const { nativePresentation } = await import('../../../tests/nativePresentation');
  function host(name: string) {
    return function Host({
      children,
      ...props
    }: PropsWithChildren<Record<string, unknown>>) {
      return createElement(name, props, children);
    };
  }
  const ScrollView = forwardRef(function ScrollView(
    { children, ...props }: PropsWithChildren<Record<string, unknown>>,
    ref,
  ) {
    useImperativeHandle(ref, () => ({
      scrollResponderScrollNativeHandleToKeyboard: scrollToKeyboard,
    }));
    return createElement('ScrollView', props, children);
  });
  return {
    ...nativePresentation,
    Keyboard: {
      addListener: vi.fn((event: string, listener: () => void) => {
        keyboardListeners.set(event, listener);
        return { remove: vi.fn(() => keyboardListeners.delete(event)) };
      }),
    },
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    Platform: { OS: 'android' },
    Pressable: ({
      children,
      ...props
    }: {
      children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
    } & Record<string, unknown>) =>
      createElement(
        'Pressable',
        props,
        typeof children === 'function' ? children({ pressed: false }) : children,
      ),
    ScrollView,
    StyleSheet: { create: (styles: unknown) => styles },
    Text: host('Text'),
    View: host('View'),
  };
});

afterEach(() => {
  keyboardListeners.clear();
  vi.clearAllMocks();
});

function tab(root: TestInstance, label: string) {
  const target = root
    .queryAll(node => node.type === 'Pressable')
    .find(node => node.props.accessibilityLabel === label);
  if (!target) throw new Error(`Tab not found: ${label}`);
  return target;
}

describe('Mobile shared layout', () => {
  it('keeps Android form content inside a height-adjusted scroll viewport', async () => {
    const view = createRoot({ textComponentTypes: ['Text'] });
    await act(async () =>
      view.render(
        <KeyboardAwareScrollView testID="form-scroll">
          <TextInputStub />
        </KeyboardAwareScrollView>,
      ),
    );

    const keyboardView = view.container.queryAll(
      node => node.type === 'KeyboardAvoidingView',
    )[0];
    const scroll = view.container.queryAll(node => node.type === 'ScrollView')[0];
    expect(keyboardView?.props.behavior).toBe('height');
    expect(scroll?.props.automaticallyAdjustKeyboardInsets).toBe(true);
    expect(scroll?.props.keyboardShouldPersistTaps).toBe('handled');
    expect(scroll?.props.keyboardDismissMode).toBe('on-drag');
    await act(async () => scroll?.props.onFocus({ target: 42 }));
    expect(scrollToKeyboard).toHaveBeenCalledWith(42, 24, true);
    await act(async () => view.unmount());
  });

  it('marks the active destination and hides navigation while typing', async () => {
    const navigate = vi.fn();
    const view = createRoot({ textComponentTypes: ['Text'] });
    await act(async () =>
      view.render(<MobileBottomNavigation active="servers" navigate={navigate} />),
    );

    expect(tab(view.container, 'Servidores').props.accessibilityState).toEqual({
      selected: true,
    });
    expect(tab(view.container, 'Servidores').props.disabled).toBe(true);
    await act(async () => tab(view.container, 'Perfil').props.onPress());
    expect(navigate).toHaveBeenCalledExactlyOnceWith('profile');

    await act(async () => keyboardListeners.get('keyboardDidShow')?.());
    expect(
      view.container.queryAll(node => node.props.accessibilityRole === 'tablist'),
    ).toHaveLength(0);

    await act(async () => keyboardListeners.get('keyboardDidHide')?.());
    expect(tab(view.container, 'Servidores')).toBeDefined();
    await act(async () => view.unmount());
  });
});

function TextInputStub() {
  return createElement('TextInput');
}
