import {
  parseInvitationToken,
  parseRecoveryCredentials,
  type RecoveryCredentials,
} from '@discordia/shared';

/**
 * Read recovery proof from the address bar and erase it immediately, so the
 * token is not left in the visible URL, the history entry or a copied link.
 */
export function takeRecoveryCredentials(
  location: Location = window.location,
  history: History = window.history,
): RecoveryCredentials | undefined {
  const credentials = parseRecoveryCredentials(location.href);
  if (credentials) {
    history.replaceState(null, '', location.pathname + location.search);
  }
  return credentials;
}

/**
 * Read an invitation token from the address bar and erase it, for the same
 * reason: whoever sees or copies the URL afterwards must not get the token.
 */
export function takeInvitationToken(
  location: Location = window.location,
  history: History = window.history,
): string | undefined {
  const token = parseInvitationToken(location.href);
  if (token) {
    history.replaceState(null, '', location.pathname + location.search);
  }
  return token;
}
