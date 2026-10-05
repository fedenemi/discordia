// packages/shared/src/auth/activeSession.ts
import type { AuthenticatedSession } from './gatewaySessionClient';
import type { AuthenticatedUser } from './types';

type SessionState = Readonly<{
  user?: AuthenticatedUser;
  session?: AuthenticatedSession;
}>;

let state: SessionState = {};
const listeners = new Set<() => void>();

function update(next: SessionState): void {
  state = next;
  listeners.forEach((listener) => listener());
}

export function subscribeToSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSessionState(): SessionState {
  return state;
}

export function setAuthenticatedUser(user: AuthenticatedUser): void {
  update({ ...state, user });
}

export function setActiveSession(session: AuthenticatedSession): void {
  update({ ...state, session });
}

export function getActiveSession(): AuthenticatedSession | undefined {
  return state.session;
}

export function clearActiveSession(): void {
  update({});
}
