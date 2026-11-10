import { act, renderHook } from '@testing-library/react';
import { StrictMode, type PropsWithChildren } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  getActiveSession,
  setActiveSession,
} from '../auth/activeSession';
import { id, login } from '../directMessages/fixtures.test-support';
import {
  PresenceProvider,
  useOptionalPresenceSession,
  usePresence,
} from './provider';

afterEach(() => clearActiveSession());
it('retains owner through navigation/token renewal and retires it on login replacement', () => {
  login();
  const close = vi.fn();
  const send = vi.fn();
  const adapter = { connect: vi.fn(() => ({ close, send })) };
  const bindLifecycle = vi.fn(() => vi.fn());
  function wrapper({ children }: PropsWithChildren) {
    return (
      <StrictMode>
        <PresenceProvider adapter={adapter} bindLifecycle={bindLifecycle}>
          {children}
        </PresenceProvider>
      </StrictMode>
    );
  }
  const hook = renderHook(
    () => ({ owner: useOptionalPresenceSession(), view: usePresence([id(2)]) }),
    { wrapper },
  );
  const owner = hook.result.current.owner;
  hook.rerender();
  expect(hook.result.current.owner).toBe(owner);
  act(() =>
    setActiveSession({ ...getActiveSession()!, accessToken: 'new-access' }),
  );
  expect(hook.result.current.owner).toBe(owner);
  act(() => login(id(7)));
  expect(hook.result.current.owner).not.toBe(owner);
  expect(owner?.getSnapshot().statuses.size).toBe(0);
  act(() => clearActiveSession());
  expect(hook.result.current.owner).toBeNull();
  expect(hook.result.current.view.connection).toBe('unavailable');
  hook.unmount();
});
it('can render the future visual surface without a provider', () => {
  const hook = renderHook(() => usePresence([id(2)]));
  expect(hook.result.current.statuses.size).toBe(0);
  hook.unmount();
});
