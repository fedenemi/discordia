import { act, useEffect } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';
import { useRefreshAfterFirstFocus } from './useRefreshAfterFirstFocus';

const focus = vi.hoisted(() => ({ current: undefined as (() => void) | undefined }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('expo-router', () => ({
  useFocusEffect: (callback: () => void) => {
    useEffect(() => {
      focus.current = callback;
      callback();
    }, [callback]);
  },
}));
function Probe({ refresh }: { refresh: () => void }) {
  useRefreshAfterFirstFocus(refresh);
  return null;
}

it('skips the mount read and refreshes the latest callback only on a later focus', async () => {
  const first = vi.fn(),
    latest = vi.fn();
  const root = createRoot();
  await act(async () => root.render(<Probe refresh={first} />));
  expect(first).not.toHaveBeenCalled();
  await act(async () => root.render(<Probe refresh={latest} />));
  expect(latest).not.toHaveBeenCalled();
  await act(async () => focus.current?.());
  expect(first).not.toHaveBeenCalled();
  expect(latest).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
});
