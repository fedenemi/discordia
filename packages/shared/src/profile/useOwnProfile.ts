import { useEffect, useState } from 'react';
import { useAuthSession } from '../auth/hooks';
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

/** Scope results to the current identity and discard late reads after cleanup. */
export function useOwnProfile(reader: ProfileReader = readMockProfile) {
  const { user, session } = useAuthSession();
  const sessionId = session?.identity.sessionId;
  const identityKey = session?.identity.userId ?? user?.email;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result>();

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
