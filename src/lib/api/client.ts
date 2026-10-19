import { sessionStore } from '../auth/session';
import { ApiError, gatewayRequest } from './http';

/**
 * All administrative features use this authenticated Gateway client.
 * Only invalid_session triggers one renewal/replay: Gateway rejects that request
 * before the owning operation runs. Network errors, arbitrary 401s, and 403s are
 * never replayed. A second invalid-session rejection ends the local session.
 */
export async function apiRequest(
  path: string,
  options: RequestInit = {},
): Promise<unknown> {
  if (options.body instanceof ReadableStream)
    throw new ApiError(0, 'non_replayable_body');
  const token = await sessionStore.accessToken();
  const sessionId = sessionStore.getSnapshot().session?.sessionId;
  try {
    return await authenticatedRequest(path, options, token, sessionId);
  } catch (error) {
    if (
      !(error instanceof ApiError) ||
      error.status !== 401 ||
      error.code !== 'invalid_session'
    ) {
      throw error;
    }
  }
  if (options.signal?.aborted) throw new ApiError(0, 'request_cancelled');
  if (sessionStore.getSnapshot().session?.sessionId !== sessionId) {
    throw new ApiError(401, 'session_changed');
  }
  // A simultaneous request may already have renewed while this 401 was in flight.
  if (sessionStore.getSnapshot().session?.accessToken === token)
    await sessionStore.renew();
  const replacement = sessionStore.requireAccessToken();
  if (sessionStore.getSnapshot().session?.sessionId !== sessionId) {
    throw new ApiError(401, 'session_changed');
  }
  try {
    return await authenticatedRequest(path, options, replacement, sessionId);
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status === 401 &&
      error.code === 'invalid_session' &&
      sessionStore.getSnapshot().session?.accessToken === replacement
    ) {
      sessionStore.invalidate();
    }
    throw error;
  }
}

async function authenticatedRequest(
  path: string,
  options: RequestInit,
  token: string,
  sessionId: string | undefined,
) {
  const headers = new Headers(options.headers);
  headers.set('Authorization', `Bearer ${token}`);
  const result = await gatewayRequest(path, { ...options, headers, credentials: 'omit' });
  if (sessionStore.getSnapshot().session?.sessionId !== sessionId) {
    throw new ApiError(401, 'session_changed');
  }
  return result;
}
