import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearActiveSession, setActiveSession } from './activeSession';
import type { AuthenticatedSession } from './gatewaySessionClient';
import {
  expireActiveSession,
  forgetExpiredSession,
  takeSessionResume,
  useResumableChannel,
  useSessionExpired,
} from './sessionExpiry';

function session(userId: string): AuthenticatedSession {
  return {
    accessToken: `token-${userId}`,
    tokenType: 'Bearer',
    accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
    sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    identity: { userId, sessionId: `session-${userId}`, isStaff: false },
  };
}

const general = { serverId: 'server-1', channelId: 'channel-1' };

/** An open text conversation whose composer holds `draft`. */
function openChannel(draft = '', channel = general) {
  const restoreDraft = vi.fn();
  const hook = renderHook(
    (props: { draft: string }) =>
      useResumableChannel(channel, props.draft, restoreDraft),
    { initialProps: { draft } },
  );
  return { ...hook, restoreDraft };
}

afterEach(() => {
  cleanup();
  forgetExpiredSession();
  clearActiveSession();
});

describe('session expiry notice', () => {
  it('shows from expiry until someone signs in', () => {
    setActiveSession(session('ana'));
    const { result } = renderHook(() => useSessionExpired());
    expect(result.current).toBe(false);

    act(() => expireActiveSession());
    expect(result.current).toBe(true);

    act(() => setActiveSession(session('ana')));
    expect(result.current).toBe(false);
  });

  it('is not shown for a logout or a session that was simply cleared', () => {
    setActiveSession(session('ana'));
    const { result } = renderHook(() => useSessionExpired());

    act(() => clearActiveSession());
    expect(result.current).toBe(false);

    act(() => setActiveSession(session('ana')));
    act(() => {
      expireActiveSession();
      forgetExpiredSession();
      clearActiveSession();
    });
    expect(result.current).toBe(false);
  });

  it('is reported after the store was already cleared and stays after another clear', () => {
    // Android: the session owner clears the store before the rejection is
    // reported, and clears local storage (and the store again) afterwards.
    setActiveSession(session('ana'));
    const { result } = renderHook(() => useSessionExpired());

    act(() => clearActiveSession());
    act(() => expireActiveSession());
    act(() => clearActiveSession());

    expect(result.current).toBe(true);
  });
});

describe('session resume', () => {
  it('returns the same user to the open channel once, with the draft', () => {
    setActiveSession(session('ana'));
    const first = openChannel('Hola eq');
    first.rerender({ draft: 'Hola equipo' });
    act(() => expireActiveSession());
    first.unmount();

    setActiveSession(session('ana'));
    expect(takeSessionResume('ana')).toEqual(general);
    expect(takeSessionResume('ana')).toBeUndefined();

    const again = openChannel();
    expect(again.restoreDraft).toHaveBeenCalledTimes(1);
    expect(again.restoreDraft).toHaveBeenCalledWith('Hola equipo');
    again.unmount();
    expect(openChannel().restoreDraft).not.toHaveBeenCalled();
  });

  it('keeps the place when the conversation unmounts before expiry is reported', () => {
    setActiveSession(session('ana'));
    const conversation = openChannel('a medio escribir');
    act(() => clearActiveSession());
    conversation.unmount();
    act(() => expireActiveSession());

    setActiveSession(session('ana'));
    expect(takeSessionResume('ana')).toEqual(general);
  });

  it('gives another account nothing and discards what was kept', () => {
    setActiveSession(session('ana'));
    openChannel('solo para Ana');
    act(() => expireActiveSession());
    cleanup();

    setActiveSession(session('bruno'));
    expect(takeSessionResume('bruno')).toBeUndefined();
    expect(openChannel().restoreDraft).not.toHaveBeenCalled();
    act(() => clearActiveSession());
    cleanup();

    setActiveSession(session('ana'));
    expect(takeSessionResume('ana')).toBeUndefined();
    expect(openChannel().restoreDraft).not.toHaveBeenCalled();
  });

  it('remembers nothing once the user left the channel or logged out', () => {
    setActiveSession(session('ana'));
    openChannel('borrador').unmount();
    act(() => expireActiveSession());
    setActiveSession(session('ana'));
    expect(takeSessionResume('ana')).toBeUndefined();

    // A logout whose in-flight requests reported the revoked session first.
    openChannel('borrador');
    act(() => {
      expireActiveSession();
      forgetExpiredSession();
      clearActiveSession();
    });
    cleanup();
    setActiveSession(session('ana'));
    expect(takeSessionResume('ana')).toBeUndefined();
  });

  it('does not restore the draft into a different channel', () => {
    setActiveSession(session('ana'));
    openChannel('para general');
    act(() => expireActiveSession());
    cleanup();

    setActiveSession(session('ana'));
    const other = openChannel('', { ...general, channelId: 'channel-2' });
    expect(other.restoreDraft).not.toHaveBeenCalled();
  });

  it('keeps the first place when the same rejection is reported twice', () => {
    setActiveSession(session('ana'));
    openChannel('uno');
    act(() => {
      expireActiveSession();
      expireActiveSession();
    });
    cleanup();

    setActiveSession(session('ana'));
    expect(takeSessionResume('ana')).toEqual(general);
  });
});
