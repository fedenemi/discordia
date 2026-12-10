import { StrictMode, type PropsWithChildren } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  getActiveSession,
  setActiveSession,
} from '../auth/activeSession';
import { DirectMessagesProvider, useOptionalDirectSession } from './provider';
import { fixture, id, login, peer } from './fixtures.test-support';
import type { DirectSession } from './session';
afterEach(() => {
  cleanup();
  clearActiveSession();
});
it('retains the login owner across token renewal and navigation, retires it on logout/replacement', async () => {
  login();
  const f = fixture();
  const bind = vi.fn(() => vi.fn());
  const createId = () => id(99);
  function wrapper({ children }: PropsWithChildren) {
    return (
      <DirectMessagesProvider
        adapter={f.adapter}
        names={f.names}
        bindLifecycle={bind}
        createId={createId}
      >
        {children}
      </DirectMessagesProvider>
    );
  }
  const view = renderHook(useOptionalDirectSession, { wrapper });
  const owner = view.result.current!;
  act(() => f.listener().ready());
  await waitFor(() => expect(owner.getSnapshot().connection).toBe('connected'));
  act(() => {
    owner.select({ userId: peer, name: 'Ana' });
    owner.getSnapshot().setDraft('private draft');
  });
  act(() =>
    setActiveSession({
      ...getActiveSession()!,
      accessToken: 'renewed-test-access',
    }),
  );
  expect(view.result.current).toBe(owner);
  expect(owner.getSnapshot().draft).toBe('private draft');
  expect(f.adapter.connect).toHaveBeenCalledOnce();
  act(() => login(id(55)));
  expect(view.result.current).not.toBe(owner);
  expect(owner.getSnapshot().draft).toBe('');
  expect(owner.getSnapshot().conversations).toEqual([]);
  act(clearActiveSession);
  expect(view.result.current).toBeNull();
  expect(f.close).toHaveBeenCalled();
});
it('survives StrictMode effect replay without leaving a disposed session or duplicate socket', async () => {
  login();
  const f = fixture();
  const bind = vi.fn(() => vi.fn());
  const createId = () => id(99);
  function wrapper({ children }: PropsWithChildren) {
    return (
      <StrictMode>
        <DirectMessagesProvider
          adapter={f.adapter}
          names={f.names}
          bindLifecycle={bind}
          createId={createId}
        >
          {children}
        </DirectMessagesProvider>
      </StrictMode>
    );
  }
  const view = renderHook(useOptionalDirectSession, {
    wrapper,
    reactStrictMode: true,
  });
  act(() => f.listener().ready());
  await waitFor(() =>
    expect(view.result.current?.getSnapshot().connection).toBe('connected'),
  );
  expect(f.adapter.connect).toHaveBeenCalledTimes(2);
  expect(f.close).toHaveBeenCalled();
});
it('initial hidden lifecycle suspends before any socket opens', () => {
  login();
  const f = fixture();
  const bind = (owner: DirectSession) => {
    owner.suspend();
    return () => {};
  };
  function wrapper({ children }: PropsWithChildren) {
    return (
      <DirectMessagesProvider
        adapter={f.adapter}
        names={f.names}
        bindLifecycle={bind}
      >
        {children}
      </DirectMessagesProvider>
    );
  }
  const view = renderHook(useOptionalDirectSession, { wrapper });
  expect(f.adapter.connect).not.toHaveBeenCalled();
  act(() => view.result.current!.resume());
  expect(f.adapter.connect).toHaveBeenCalledOnce();
});
