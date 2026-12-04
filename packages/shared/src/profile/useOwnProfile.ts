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

type Scope = {
  identityKey: string;
  sessionId: string | undefined;
  attempt: number;
  reader: ProfileReader;
};

type Result = Scope & { state: ProfileState };

type Known = { identityKey: string; profile: OwnProfile };

/** A read counts only for the identity, session, attempt and reader it ran for. */
function stateFor(
  result: Result | undefined,
  scope: Scope | undefined,
): ProfileState {
  return scope &&
    result &&
    result.identityKey === scope.identityKey &&
    result.sessionId === scope.sessionId &&
    result.attempt === scope.attempt &&
    result.reader === scope.reader
    ? result.state
    : { status: 'loading' };
}

/** Read again when Users announces that this account's profile changed (an
 * edit here or on another device) and when the session socket asks for a
 * re-read; other accounts' edits are ignored. */
function useProfileRefresh(ownUserId: string | undefined, reload: () => void) {
  useLiveEvent('user.profile.updated', (dispatch) => {
    if (ownUserId && dispatch.data.user_id === ownUserId) reload();
  });
  useLiveResync(reload);
}

/** Scope results to the current identity and discard late reads after cleanup.
 *
 * `state` describes the read in flight, so it returns to `loading` on every
 * re-read. `profile` is what a screen should show: the last profile Users
 * confirmed for this identity, kept while it is read again or when that re-read
 * fails, so a refresh neither blanks the screen nor unmounts a half-written
 * edit. It never outlives the identity: logout or another account clears it.
 *
 * `accept` records the profile a save just returned and reads again. The PATCH
 * answer is authoritative, so the screen shows the new values at once instead
 * of the previous ones until the read completes. */
export function useOwnProfile(reader: ProfileReader = readMockProfile) {
  const { user, session } = useAuthSession();
  const sessionId = session?.identity.sessionId;
  const identityKey = session?.identity.userId ?? user?.email;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result>();
  const [known, setKnown] = useState<Known>();
  const reload = () => setAttempt((value) => value + 1);
  useProfileRefresh(session?.identity.userId, reload);

  useEffect(() => {
    setResult(undefined);
    if (!user || !identityKey) return;
    const currentUser = user;
    let active = true;
    const context = { identityKey, sessionId, attempt, reader };
    async function load() {
      try {
        const profile = await reader(currentUser);
        if (!active) return;
        setResult({ ...context, state: { status: 'ready', profile } });
        setKnown({ identityKey: context.identityKey, profile });
      } catch {
        if (active) setResult({ ...context, state: { status: 'error' } });
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [user?.email, identityKey, sessionId, reader, attempt]);

  const scope =
    user && identityKey
      ? { identityKey, sessionId, attempt, reader }
      : undefined;
  const state = stateFor(result, scope);
  const kept = scope && known?.identityKey === identityKey ? known : undefined;
  function accept(saved: OwnProfile) {
    if (identityKey) setKnown({ identityKey, profile: saved });
    reload();
  }
  const profile = state.status === 'ready' ? state.profile : kept?.profile;
  return { state, profile, retry: reload, accept };
}
