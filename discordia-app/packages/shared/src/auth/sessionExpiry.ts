import { useEffect, useSyncExternalStore } from 'react';

import {
  clearActiveSession,
  getActiveSession,
  subscribeToSession,
} from './activeSession';

/**
 * What both clients need when a session ends on its own (it expired or was
 * revoked) rather than through logout: a reason to show on the sign-in screen,
 * and the text channel the user had open, with its unsent draft, so that
 * signing in again returns to the same place.
 *
 * Everything here is module memory, on purpose. Both clients reach the sign-in
 * screen by switching screens on the session store inside the same page or app
 * process, so memory survives exactly the moment that matters. Writing it to
 * browser storage or the device store would leave a draft (message content) and
 * the place someone was reading on a shared device after they are signed out,
 * and would need its own expiry and cleanup. The cost is that a page reload or
 * an app restart at the sign-in screen forgets the place.
 *
 * The record is tied to a user id: only that user gets it back, and any other
 * account that signs in discards it without seeing it.
 */
export const SESSION_EXPIRED_NOTICE =
  'Tu sesión expiró. Volvé a iniciar sesión para continuar.';

export type SessionResumePoint = Readonly<{
  serverId: string;
  channelId: string;
}>;

type RememberedChannel = SessionResumePoint &
  Readonly<{ userId: string; draft: string }>;

/** The text channel the signed-in user has open right now. */
let open: RememberedChannel | undefined;
/** Where an expired session left its user, until that user is back there. */
let resume: RememberedChannel | undefined;
/** The workspace was already sent to `resume`; only its draft is still owed. */
let navigated = false;
let expired = false;

/**
 * End the login because the server rejected the credential. Use it as the
 * `onInvalid` of `createSessionRefresh` instead of `clearActiveSession`, which
 * stays the plain "no session" used by logout and by startup.
 *
 * It may run after the session store was already cleared (the Android session
 * owner clears it before reporting the rejection) and more than once for the
 * same rejection, so it reads nothing from the store and the first call wins.
 */
export function expireActiveSession(): void {
  if (!expired) {
    resume = open;
    navigated = false;
  }
  expired = true;
  open = undefined;
  clearActiveSession();
}

/** An explicit logout is a decision to leave: no notice, nothing to resume. */
export function forgetExpiredSession(): void {
  expired = false;
  open = undefined;
  resume = undefined;
}

function expiredAndSignedOut(): boolean {
  return expired && !getActiveSession();
}

/**
 * True while the sign-in screen is showing because the session expired. Every
 * change to it comes with a session-store update, which is the subscription.
 */
export function useSessionExpired(): boolean {
  return useSyncExternalStore(
    subscribeToSession,
    expiredAndSignedOut,
    expiredAndSignedOut,
  );
}

/**
 * Where to take the user who just signed in. The workspace asks when it mounts
 * and gets the place once, so a later re-render cannot pull the user back to
 * it. Signing in closes the expiry notice, and a different account than the one
 * that expired discards the remembered place and draft.
 *
 * The draft stays until its channel opens (`useResumableChannel`), because the
 * conversation only mounts after navigation data has loaded.
 */
export function takeSessionResume(
  userId: string,
): SessionResumePoint | undefined {
  expired = false;
  if (resume?.userId !== userId) resume = undefined;
  if (!resume || navigated) return undefined;
  navigated = true;
  return { serverId: resume.serverId, channelId: resume.channelId };
}

/**
 * Keep the open text channel and its draft resumable, and hand back the draft
 * when the user returns to that channel after an expired session.
 *
 * Only an open text conversation calls this, so a voice channel is never
 * remembered: reopening one on Android would join it without being asked.
 */
export function useResumableChannel(
  channel: SessionResumePoint,
  draft: string,
  restoreDraft: (text: string) => void,
): void {
  const { serverId, channelId } = channel;
  useEffect(() => {
    const userId = getActiveSession()?.identity.userId;
    if (resume?.channelId === channelId && resume.userId === userId) {
      const text = resume.draft;
      resume = undefined;
      if (text) restoreDraft(text);
    }
    return () => {
      // The session ending unmounts the conversation too, sometimes before the
      // rejection is reported; that must not erase the place being kept.
      if (getActiveSession()) open = undefined;
    };
    // `restoreDraft` is rebuilt every render; the channel is the only input.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channelId]);
  useEffect(() => {
    const userId = getActiveSession()?.identity.userId;
    if (userId) open = { userId, serverId, channelId, draft };
  }, [serverId, channelId, draft]);
}
