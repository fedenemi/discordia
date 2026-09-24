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
