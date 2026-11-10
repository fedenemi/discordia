import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { getSessionState, subscribeToSession } from '../auth/activeSession';
import type { ProfileReader, ProfileUpdater } from '../profile/profile';
import { GatewayProfileError } from '../profile/gatewayProfile';
import { isActivityPreference, type ActivityPreference } from './protocol';

type State = {
  preference?: ActivityPreference;
  loading: boolean;
  saving: boolean;
  uncertain: boolean;
  error: string | null;
};
const initial: State = {
  loading: true,
  saving: false,
  uncertain: false,
  error: null,
};

/** Confirm writes through Users, reconcile ambiguous outcomes without replay and
 * prevent old-login results from becoming current preferences. Missing fields
 * on older backends remain unavailable instead of becoming automatic.
 */
class ActivityPreferenceSession {
  private identity = getSessionState().session?.identity;
  private state: State = initial;
  private generation = 0;
  private busy = false;
  private retired = false;
  private listeners = new Set<() => void>();
  private unsubscribe?: () => void;
  constructor(
    private reader: ProfileReader,
    private updater: ProfileUpdater,
  ) {}
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private current(attempt = this.generation) {
    const active = getSessionState().session?.identity;
    return (
      !this.retired &&
      attempt === this.generation &&
      !!active &&
      active.userId === this.identity?.userId &&
      active.sessionId === this.identity?.sessionId
    );
  }
  private update(state: State) {
    this.state = state;
    this.listeners.forEach((listener) => listener());
  }
  mount = () => {
    this.retired = false;
    this.unsubscribe = subscribeToSession(() => {
      if (!this.current()) this.dispose();
    });
    void this.refresh();
  };
  dispose = () => {
    this.retired = true;
    this.generation++;
    this.busy = false;
    this.unsubscribe?.();
    this.update(initial);
  };
  private async read(attempt: number, uncertain: boolean) {
    const user = getSessionState().user;
    if (!user) {
      if (this.current(attempt)) this.readFailed(uncertain);
      return;
    }
    try {
      const profile = await this.reader(user);
      if (!this.current(attempt)) return;
      this.update({
        loading: false,
        saving: false,
        uncertain: false,
        preference: profile.activityPreference,
        error: profile.activityPreference
          ? null
          : 'El estado de actividad no está disponible.',
      });
    } catch {
      if (this.current(attempt)) this.readFailed(uncertain);
    }
  }
  private readFailed(uncertain: boolean) {
    this.update({
      loading: false,
      saving: false,
      uncertain,
      error: 'No pudimos consultar el estado de actividad.',
    });
  }
  refresh = async () => {
    if (this.busy || !this.current()) return;
    this.busy = true;
    const attempt = ++this.generation;
    this.update({ ...this.state, loading: true });
    await this.read(attempt, this.state.uncertain);
    if (this.current(attempt)) this.busy = false;
  };
  save = async (preference: ActivityPreference) => {
    if (
      !this.current() ||
      !isActivityPreference(preference) ||
      this.busy ||
      this.state.uncertain ||
      !this.state.preference ||
      preference === this.state.preference
    )
      return;
    this.busy = true;
    const attempt = ++this.generation;
    this.update({ ...this.state, saving: true, error: null });
    try {
      const profile = await this.updater({ activityPreference: preference });
      if (!isActivityPreference(profile.activityPreference))
        throw new Error('Missing preference');
      if (this.current(attempt))
        this.update({
          ...this.state,
          preference: profile.activityPreference,
          saving: false,
          uncertain: false,
          error: null,
        });
    } catch (error) {
      if (this.current(attempt)) await this.recover(error, attempt);
    } finally {
      if (this.current(attempt)) this.busy = false;
    }
  };
  private async recover(error: unknown, attempt: number) {
    const rejected =
      error instanceof GatewayProfileError &&
      ['invalid_profile', 'missing_session', 'unauthorized'].includes(
        error.code,
      );
    if (rejected)
      this.update({
        ...this.state,
        saving: false,
        error: 'No pudimos guardar el estado de actividad.',
      });
    else await this.read(attempt, true);
  }
}

/** Each mounted editor owns its requests; token renewal retains the logical login.
 * `uncertain` prevents another write until a successful explicit read establishes
 * authority. No preference or pending command is persisted in client storage.
 */
export function useActivityPreference(
  reader: ProfileReader,
  updater: ProfileUpdater,
) {
  const { session } = useSyncExternalStore(
    subscribeToSession,
    getSessionState,
    getSessionState,
  );
  const userId = session?.identity.userId;
  const sessionId = session?.identity.sessionId;
  const owner = useMemo(
    () => new ActivityPreferenceSession(reader, updater),
    [reader, updater, userId, sessionId],
  );
  useEffect(() => {
    owner.mount();
    return owner.dispose;
  }, [owner]);
  const state = useSyncExternalStore(
    owner.subscribe,
    owner.getSnapshot,
    owner.getSnapshot,
  );
  return { ...state, refresh: owner.refresh, save: owner.save };
}
