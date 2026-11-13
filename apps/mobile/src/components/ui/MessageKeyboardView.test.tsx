import { act, createElement, forwardRef, useImperativeHandle } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';
import { MessageKeyboardView } from './MessageKeyboardView';
const geometry = vi.hoisted(() => ({ y: 132 }));
vi.mock('react-native', () => ({
  Platform: { OS: 'android' },
  View: forwardRef(function MockView(props: { children?: React.ReactNode }, ref) {
    useImperativeHandle(ref, () => ({
      measureInWindow: (callback: (x: number, y: number) => void) =>
        callback(0, geometry.y),
    }));
    return createElement('View', props, props.children);
  }),
  KeyboardAvoidingView: (props: object) => createElement('KeyboardAvoidingView', props),
}));
it('uses the measured window origin, including a growing header, instead of only the safe-area inset', async () => {
  const view = createRoot();
  await act(async () => view.render(<MessageKeyboardView topInset={24} />));
  const frame = () =>
    view.container.queryAll(node => node.type === 'KeyboardAvoidingView')[0];
  const wrapper = view.container.queryAll(node => node.type === 'View')[0];
  await act(async () => wrapper.props.onLayout());
  expect(frame().props.keyboardVerticalOffset).toBe(132);
  geometry.y = 190;
  await act(async () => wrapper.props.onLayout());
  expect(frame().props.keyboardVerticalOffset).toBe(190);
  expect(frame().props.behavior).toBe('height');
  await act(async () => view.unmount());
});
