import type { RecoveryCredentials } from './types';

/**
 * Read recovery proof from a URL fragment without accepting partial links.
 *
 * Notifications deliberately puts both values after `#` so browsers do not send
 * them in ordinary HTTP requests. Platform code must remove the fragment from its
 * visible navigation state immediately after calling this parser.
 */
export function parseRecoveryCredentials(
  fragmentOrUrl: string,
): RecoveryCredentials | undefined {
  const marker = fragmentOrUrl.indexOf('#');
  if (marker < 0) return undefined;

  const params = new URLSearchParams(fragmentOrUrl.slice(marker + 1));
  const resetId = params.get('reset_id');
  const token = params.get('token');
  if (!resetId || !token) return undefined;
  return { resetId, token };
}

/**
 * The same proof as a link the Android app opens through its own scheme.
 *
 * The emailed link is an HTTPS page, so on a phone it opens the browser. Web
 * offers this link there as an explicit choice; it is never followed
 * automatically, because another installed app could claim the scheme.
 */
export function recoveryAppLink(credentials: RecoveryCredentials): string {
  const proof = new URLSearchParams({
    reset_id: credentials.resetId,
    token: credentials.token,
  });
  return `discordia://reset-password#${proof.toString()}`;
}
