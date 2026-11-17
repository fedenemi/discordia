import { useEffect, useState } from 'react';
import { useAuthSession } from '../auth/hooks';
import { useLiveEvent, useLiveResync } from '../live/LiveGatewayProvider';
import {
  readMockProfile,
  type OwnProfile,
  type ProfileReader,
} from './profile';

type ProfileState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; profile: OwnProfile };

type Result = {
  identityKey: string;
  sessionId: string | undefined;
  attempt: number;
  reader: ProfileReader;
  state: ProfileState;
};

/** Scope results to the current identity and discard late reads after cleanup.
 * The profile is read again when Users announces that this account's profile
 * changed (an edit here or on another device) and when the session socket asks
 * for a re-read; other accounts' edits are ignored. */
export function useOwnProfile(reader: ProfileReader = readMockProfile) {
  const { user, session } = useAuthSession();
  const sessionId = session?.identity.sessionId;
  const identityKey = session?.identity.userId ?? user?.email;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result>();
  const ownUserId = session?.identity.userId;
  useLiveEvent('user.profile.updated', (dispatch) => {
    if (ownUserId && dispatch.data.user_id === ownUserId)
      setAttempt((value) => value + 1);
  });
  useLiveResync(() => setAttempt((value) => value + 1));

  useEffect(() => {
    setResult(undefined);
    if (!user || !identityKey) return;
    const currentUser = user;
    let active = true;
    const context = { identityKey, sessionId, attempt, reader };
    async function load() {
      try {
        const profile = await reader(currentUser);
        if (active)
          setResult({ ...context, state: { status: 'ready', profile } });
      } catch {
        if (active) setResult({ ...context, state: { status: 'error' } });
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [user?.email, identityKey, sessionId, reader, attempt]);

  const state: ProfileState =
    user &&
    identityKey &&
    result &&
    result.identityKey === identityKey &&
    result.sessionId === sessionId &&
    result.attempt === attempt &&
    result.reader === reader
      ? result.state
      : { status: 'loading' };
  return { state, retry: () => setAttempt((value) => value + 1) };
}
