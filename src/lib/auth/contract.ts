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
