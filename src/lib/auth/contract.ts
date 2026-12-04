import { ApiError } from '../api/http';

export type StaffSession = {
  accessToken: string;
  accessExpiresAt: number;
  sessionExpiresAt: number;
  userId: string;
  sessionId: string;
  isStaff: boolean;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Recognize Users' `202` answer to a password login for an account with two-factor
 * authentication. The transport returns only bodies, so the answer is told apart by
 * its `two_factor_required` marker; `null` means "not a challenge" and the caller
 * validates a session instead. The challenge proves the password step, so a body
 * that claims to be one but also carries credentials, or lacks a bounded challenge
 * and an expiry, is rejected instead of being guessed at.
 */
export function parseSecondFactorChallenge(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const body = value as Record<string, unknown>;
  if (body.two_factor_required === undefined) return null;
  if (
    body.two_factor_required !== true ||
    typeof body.challenge !== 'string' ||
    body.challenge.length < 1 ||
    body.challenge.length > 128 ||
    typeof body.expires_at !== 'string' ||
    !Number.isFinite(Date.parse(body.expires_at)) ||
    body.access_token !== undefined ||
    body.refresh_token !== undefined
  )
    throw new ApiError(202, 'invalid_response');
  return body.challenge;
}

/** Validate Users' cookie-delivery response before it becomes browser session state. */
export function parseSession(value: unknown): StaffSession {
  if (typeof value !== 'object' || value === null)
    throw new ApiError(200, 'invalid_response');
  const body = value as Record<string, unknown>;
  const identity = body.identity as Record<string, unknown> | null;
  const accessExpiry =
    typeof body.access_token_expires_at === 'string'
      ? Date.parse(body.access_token_expires_at)
      : NaN;
  const sessionExpiry =
    typeof body.session_expires_at === 'string'
      ? Date.parse(body.session_expires_at)
      : NaN;
  if (
    typeof body.access_token !== 'string' ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(body.access_token) ||
    body.access_token.length > 4096 ||
    body.token_type !== 'Bearer' ||
    body.refresh_token !== undefined ||
    !Number.isFinite(accessExpiry) ||
    !Number.isFinite(sessionExpiry) ||
    sessionExpiry <= Date.now() ||
    accessExpiry <= Date.now() ||
    !identity ||
    typeof identity !== 'object' ||
    typeof identity.user_id !== 'string' ||
    !uuid.test(identity.user_id) ||
    typeof identity.session_id !== 'string' ||
    !uuid.test(identity.session_id) ||
    typeof identity.is_staff !== 'boolean'
  )
    throw new ApiError(200, 'invalid_response');
  return {
    accessToken: body.access_token,
    accessExpiresAt: accessExpiry,
    sessionExpiresAt: sessionExpiry,
    userId: identity.user_id,
    sessionId: identity.session_id,
    isStaff: identity.is_staff,
  };
}
