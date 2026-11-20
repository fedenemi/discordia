import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearActiveSession, setActiveSession } from './activeSession';
import {
  GatewaySessionError,
  type AuthenticatedSession,
} from './gatewaySessionClient';
import {
  createSessionRefresh,
  SESSION_REFRESH_LEAD_MS,
  SESSION_REFRESH_RETRY_MS,
} from './sessionRefresh';

function session(expiresInMs: number): AuthenticatedSession {
  return {
    accessToken: 'a.b.c',
    tokenType: 'Bearer',
    accessTokenExpiresAt: new Date(Date.now() + expiresInMs).toISOString(),
    sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    identity: { userId: 'u', sessionId: 's', isStaff: false },
  };
}

describe('createSessionRefresh', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearActiveSession();
  });
  afterEach(() => {
    vi.useRealTimers();
    clearActiveSession();
  });

  it('refreshes shortly before the access token expires', async () => {
    const refresh = vi.fn(async () => setActiveSession(session(900_000)));
    setActiveSession(session(300_000));
    const stop = createSessionRefresh({ refresh, onInvalid: vi.fn() }).start();

    await vi.advanceTimersByTimeAsync(300_000 - SESSION_REFRESH_LEAD_MS - 1);
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    stop();
  });

  it('does nothing while there is no session and follows a later login', async () => {
    const refresh = vi.fn(async () => undefined);
    const stop = createSessionRefresh({ refresh, onInvalid: vi.fn() }).start();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(refresh).not.toHaveBeenCalled();

    setActiveSession(session(SESSION_REFRESH_LEAD_MS));
    await vi.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledTimes(1);
    stop();
  });

  it('ends the login when the credential is rejected', async () => {
    const onInvalid = vi.fn();
    const refresh = vi.fn(async () => {
      throw new GatewaySessionError('invalid_credentials', 'x');
    });
    setActiveSession(session(0));
    const stop = createSessionRefresh({ refresh, onInvalid }).start();

    await vi.advanceTimersByTimeAsync(0);
    expect(onInvalid).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    stop();
  });

  it('keeps the session and retries with back-off on an uncertain failure', async () => {
    const onInvalid = vi.fn();
    const refresh = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new GatewaySessionError('network_error', 'x'))
      .mockRejectedValueOnce(new Error('503'))
      .mockImplementation(async () => setActiveSession(session(900_000)));
    setActiveSession(session(0));
    const stop = createSessionRefresh({ refresh, onInvalid }).start();

    await vi.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(SESSION_REFRESH_RETRY_MS[0]);
    expect(refresh).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(SESSION_REFRESH_RETRY_MS[1]);
    expect(refresh).toHaveBeenCalledTimes(3);
    expect(onInvalid).not.toHaveBeenCalled();
    stop();
  });

  it('shares one in-flight refresh between concurrent callers', async () => {
    let release: () => void = () => undefined;
    const refresh = vi.fn(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    const owner = createSessionRefresh({ refresh, onInvalid: vi.fn() });

    const first = owner.refreshNow();
    const second = owner.refreshNow();
    await vi.advanceTimersByTimeAsync(0);
    release();
    await Promise.all([first, second]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('stops scheduling after stop', async () => {
    const refresh = vi.fn(async () => undefined);
    setActiveSession(session(300_000));
    createSessionRefresh({ refresh, onInvalid: vi.fn() }).start()();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(refresh).not.toHaveBeenCalled();
  });
});
