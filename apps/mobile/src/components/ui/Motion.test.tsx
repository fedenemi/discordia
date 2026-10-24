import { act, createElement, useState, type PropsWithChildren } from 'react';
import { createRoot } from 'test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MotionPreference } from './motion';
import { MotionPressable } from './MotionPressable';
import { MotionView } from './MotionView';
import { MotionModal } from './MotionModal';
import { theme } from './theme';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const driver = vi.hoisted(() => ({
  timing: vi.fn((value: number, _config: unknown) => value),
  delay: vi.fn((_delay: number, animation: unknown) => animation),
  cancel: vi.fn(),
  listener: undefined as undefined | ((value: boolean) => void),
  remove: vi.fn(),
}));
vi.mock('react-native', () => ({
  View: 'View',
  Modal: 'Modal',
  StyleSheet: { create: (styles: unknown) => styles },
  Pressable: 'Pressable',
  AccessibilityInfo: {
    addEventListener: (_name: string, listener: (value: boolean) => void) => {
      driver.listener = listener;
      return { remove: driver.remove };
    },
  },
}));
vi.mock('react-native-reanimated', async () => {
  const { useRef } = await import('react');
  return {
    default: { View: 'View', createAnimatedComponent: (component: unknown) => component },
    Easing: { bezier: () => 'ease' },
    ReduceMotion: { System: 'system' },
    useReducedMotion: () => false,
    useSharedValue: (value: number) => useRef({ value }).current,
    useAnimatedStyle: (style: () => unknown) => style(),
    cancelAnimation: driver.cancel,
    withTiming: driver.timing,
    withDelay: driver.delay,
  };
});
afterEach(() => vi.clearAllMocks());

function Draft() {
  const [draft, setDraft] = useState('');
  return createElement('Draft', { draft, setDraft });
}
function Preference({ children }: PropsWithChildren) {
  return <MotionPreference>{children}</MotionPreference>;
}

describe('Native motion boundaries', () => {
  it('holds a dashboard section behind coverage and releases it without replacing its draft', async () => {
    const view = createRoot();
    const section = (start: boolean, active = true) => (
      <MotionView
        start={start}
        active={active}
        delay={420}
        duration={580}
        scaleFrom={0.98}>
        <Draft />
      </MotionView>
    );
    await act(async () => view.render(section(false)));
    expect(driver.timing).not.toHaveBeenCalled();
    const draft = () => view.container.queryAll(node => node.type === 'Draft')[0];
    await act(async () => draft().props.setDraft('Retained'));
    await act(async () => view.render(section(true)));
    expect(driver.delay).toHaveBeenCalledWith(420, 1, 'system');
    expect(driver.timing).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ duration: 580 }),
    );
    await act(async () => view.render(section(true, false)));
    expect(draft().props.draft).toBe('Retained');
    await act(async () => view.unmount());
  });
  it('keeps full-screen modal entrances dark and forwards native dismissal immediately', async () => {
    const view = createRoot();
    const close = vi.fn();
    await act(async () =>
      view.render(
        <MotionModal visible onRequestClose={close}>
          <Draft />
        </MotionModal>,
      ),
    );
    const modal = view.container.queryAll(node => node.type === 'Modal')[0];
    expect(modal.props.backdropColor).toBe(theme.colors.background);
    await act(async () => modal.props.onRequestClose());
    expect(close).toHaveBeenCalledOnce();
    await act(async () => view.unmount());
  });
  it('forwards press events and cancels motion when the OS preference changes', async () => {
    const view = createRoot();
    const onPress = vi.fn();
    const onPressIn = vi.fn();
    await act(async () =>
      view.render(
        <Preference>
          <MotionPressable onPress={onPress} onPressIn={onPressIn} />
        </Preference>,
      ),
    );
    const press = () => view.container.queryAll(node => node.type === 'Pressable')[0];
    await act(async () => press().props.onPressIn({ nativeEvent: {} }));
    expect(onPressIn).toHaveBeenCalledOnce();
    expect(driver.timing).toHaveBeenLastCalledWith(
      0.975,
      expect.objectContaining({ reduceMotion: 'system' }),
    );
    const before = driver.timing.mock.calls.length;
    await act(async () => driver.listener?.(true));
    expect(driver.cancel).toHaveBeenCalled();
    expect(driver.timing).toHaveBeenCalledTimes(before);
    await act(async () => press().props.onPress());
    expect(onPress).toHaveBeenCalledOnce();
    await act(async () => view.unmount());
    expect(driver.remove).toHaveBeenCalledOnce();
  });

  it('keeps disabled controls still and preserves their native disabled state', async () => {
    const view = createRoot();
    await act(async () =>
      view.render(<MotionPressable disabled accessibilityState={{ disabled: true }} />),
    );
    const press = view.container.queryAll(node => node.type === 'Pressable')[0];
    await act(async () => press.props.onHoverIn({}));
    expect(press.props.disabled).toBe(true);
    expect(driver.timing).toHaveBeenLastCalledWith(1, expect.anything());
    await act(async () => view.unmount());
  });

  it('replays a retained panel without remounting its draft or delaying hiding', async () => {
    const view = createRoot();
    const render = (active: boolean) => (
      <MotionView active={active} accessibilityElementsHidden={!active}>
        <Draft />
      </MotionView>
    );
    await act(async () => view.render(render(true)));
    const draft = () => view.container.queryAll(node => node.type === 'Draft')[0];
    await act(async () => draft().props.setDraft('Borrador sin enviar'));
    await act(async () => view.render(render(false)));
    expect(
      view.container.queryAll(node => node.type === 'View')[0].props
        .accessibilityElementsHidden,
    ).toBe(true);
    await act(async () => view.render(render(true)));
    expect(draft().props.draft).toBe('Borrador sin enviar');
    await act(async () => view.unmount());
  });
});
