import { getActiveSession, parseInvitationToken } from '@discordia/shared';

type PendingInvitation = {
  token: string;
  login?: string;
};

// Expo remounts a route when its fragment is removed. Keep this bearer only in
// process memory, and bind it to the first login that can redeem it.
let pending: PendingInvitation | undefined;

function currentLogin(): string | undefined {
  const identity = getActiveSession()?.identity;
  return identity ? `${identity.userId}:${identity.sessionId}` : undefined;
}

export function rememberNativeInvitation(url: string): string | undefined {
  const token = parseInvitationToken(url);
  pending = token ? { token, login: currentLogin() } : undefined;
  return token;
}

export function readNativeInvitation(): string | undefined {
  if (!pending) return undefined;
  const login = currentLogin();
  if (pending.login && pending.login !== login) {
    pending = undefined;
    return undefined;
  }
  if (login && !pending.login) pending.login = login;
  return pending.token;
}

export function clearNativeInvitation(): void {
  pending = undefined;
}

export function destinationAfterAuthentication(): '/invite' | '/home' {
  return readNativeInvitation() ? '/invite' : '/home';
}
