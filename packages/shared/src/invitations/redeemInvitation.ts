import { getActiveSession } from '../auth/activeSession';
import type { AuthenticatedSession } from '../auth/gatewaySessionClient';

const PATH = '/api/v1/servers/invitations/redeem';
const TIMEOUT_MS = 15_000;
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export type InvitationJoin = Readonly<{ serverId: string; joined: boolean }>;
export type InvitationRedemption = (
  token: string,
  signal: AbortSignal,
) => Promise<InvitationJoin>;

/** Both clients accept the same fragment contract, while their route layer
 * removes it from visible navigation. The server repeats canonical validation.
 */
export function parseInvitationToken(
  fragmentOrUrl: string,
): string | undefined {
  const marker = fragmentOrUrl.indexOf('#');
  if (marker < 0) return undefined;
  return /^#token=([A-Za-z0-9_-]{43})$/.exec(fragmentOrUrl.slice(marker))?.[1];
}

/**
 * The same invitation as a link the Android app opens through its own scheme.
 * Web offers it on a phone, where the HTTPS invitation opens the browser.
 */
export function invitationAppLink(token: string): string {
  return `discordia://invite#token=${token}`;
}

export class InvitationJoinError extends Error {
  constructor(
    public readonly code:
      'session_expired' | 'unavailable' | 'uncertain' | 'unexpected_response',
  ) {
    super(
      {
        session_expired:
          'La sesión terminó. Iniciá sesión nuevamente y volvé a abrir el enlace.',
        unavailable:
          'La invitación no está disponible. Puede haber vencido, sido revocada o no permitir tu ingreso.',
        uncertain:
          'No pudimos confirmar si entraste. Revisá Mis servidores antes de volver a intentar.',
        unexpected_response: 'El servidor devolvió una respuesta inesperada.',
      }[code],
    );
    this.name = 'InvitationJoinError';
  }
}

function requireSameLogin(expected: AuthenticatedSession): void {
  const current = getActiveSession();
  if (
    current?.identity.userId !== expected.identity.userId ||
    current.identity.sessionId !== expected.identity.sessionId
  )
    throw new InvitationJoinError('session_expired');
}

function parseJoin(body: unknown, status: number): InvitationJoin {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    throw new InvitationJoinError('unexpected_response');
  const result = body as Record<string, unknown>;
  if (
    typeof result.server_id !== 'string' ||
    !uuid.test(result.server_id) ||
    typeof result.membership_id !== 'string' ||
    !uuid.test(result.membership_id) ||
    result.joined !== (status === 201)
  )
    throw new InvitationJoinError('unexpected_response');
  return { serverId: result.server_id, joined: result.joined };
}

/** Redeem through Gateway with the current login, never with the invitation as
 * authentication. A timeout or lost response may follow a committed join, so
 * callers must present an uncertain result instead of claiming failure.
 *
 * Check the aborted property before dispatch and after reading the response:
 * React Native may not implement AbortSignal.throwIfAborted(). The second check
 * also rejects late success when fetch or response parsing ignores cancellation.
 * Cancellation stops local waiting; it cannot roll back a committed membership.
 * Logout or login replacement fences results, while token renewal in the same
 * login preserves the attempt. Every exit releases the timer and abort listener.
 */
export function createGatewayInvitationRedemption(
  apiBaseUrl: string,
  fetcher: typeof fetch = globalThis.fetch,
): InvitationRedemption {
  const url = `${apiBaseUrl.replace(/\/$/, '')}${PATH}`;
  return async (token, signal) => {
    const session = getActiveSession();
    if (!session) throw new InvitationJoinError('session_expired');
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    const timeout = setTimeout(cancel, TIMEOUT_MS);
    try {
      if (controller.signal.aborted) throw new Error('Request aborted');
      const response = await fetcher(url, {
        method: 'POST',
        signal: controller.signal,
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.accessToken}`,
        },
        body: JSON.stringify({ token }),
      });
      requireSameLogin(session);
      if (response.status === 401)
        throw new InvitationJoinError('session_expired');
      if (response.status === 404) throw new InvitationJoinError('unavailable');
      if (response.status !== 200 && response.status !== 201)
        throw new InvitationJoinError('uncertain');
      const body: unknown = await response.json();
      if (controller.signal.aborted) throw new Error('Request aborted');
      requireSameLogin(session);
      return parseJoin(body, response.status);
    } catch (error) {
      requireSameLogin(session);
      if (error instanceof InvitationJoinError) throw error;
      throw new InvitationJoinError('uncertain');
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
    }
  };
}
