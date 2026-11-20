import { getActiveSession } from '../auth/activeSession';

/** Account-wide `push_enabled` switch owned by Notifications (push-notifications-v1). */
export type PushSettings = Readonly<{ pushEnabled: boolean }>;
export type PushPlatform = 'android' | 'web';

/**
 * `unavailable` is the contract's `404`: the deployment has push disabled, so clients hide
 * their push controls instead of presenting an error. Every other failure is retryable UI
 * feedback; Notifications remains the only authority for the stored switch and devices.
 */
export type PushNotificationsErrorCode =
  | 'unavailable'
  | 'session_expired'
  | 'invalid_request'
  | 'request_failed'
  | 'unexpected_response';

export class PushNotificationsError extends Error {
  constructor(readonly code: PushNotificationsErrorCode) {
    super(code);
    this.name = 'PushNotificationsError';
  }
}

export type PushNotificationsAdapter = Readonly<{
  readSettings(signal: AbortSignal): Promise<PushSettings>;
  writeSettings(
    pushEnabled: boolean,
    signal: AbortSignal,
  ): Promise<PushSettings>;
  registerDevice(
    installationId: string,
    platform: PushPlatform,
    token: string,
    signal: AbortSignal,
  ): Promise<void>;
  deleteDevice(installationId: string, signal: AbortSignal): Promise<void>;
}>;

/**
 * Navigation target carried by a content-free push. Only identifiers travel in the FCM `data`
 * map; the destination's existing owner (server navigation or the DM session) authorizes the
 * view again, so a target is never an access grant.
 */
export type PushNotificationTarget =
  | Readonly<{
      kind: 'mention';
      serverId: string;
      channelId: string;
      messageId: string;
    }>
  | Readonly<{
      kind: 'direct_message';
      conversationId: string;
      authorId: string;
      messageId: string;
    }>
  /**
   * A private call that is ringing, or (`ended`) the notice that replaced it when
   * ringing stopped. Both open the caller's conversation; whether the call can still
   * be answered is decided by the call session, never by this payload.
   */
  | Readonly<{
      kind: 'call';
      callId: string;
      conversationId: string;
      callerId: string;
      ended: boolean;
    }>;

const canonicalUuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Contract: 1–4,096 visible ASCII characters without whitespace.
const deviceToken = /^[\x21-\x7e]{1,4096}$/;
const REQUEST_TIMEOUT_MS = 8_000;
const MAX_SETTINGS_BODY_CHARS = 4_096;
const LOGOUT_DELETE_TIMEOUT_MS = 3_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Installation IDs are generated once per app installation or browser profile. */
export function isPushInstallationId(value: unknown): value is string {
  return typeof value === 'string' && canonicalUuid.test(value);
}

/**
 * Parse an FCM `data` map (Android notification extras or the Web service-worker payload).
 * Anything other than the v1 kinds with canonical lowercase UUIDs is ignored, so a
 * malformed or foreign payload can never steer navigation.
 */
export function parsePushNotificationTarget(
  data: unknown,
): PushNotificationTarget | undefined {
  if (!isRecord(data)) return undefined;
  const id = (key: string) => {
    const value = data[key];
    return isPushInstallationId(value) ? value : undefined;
  };
  if (data.type === 'call' || data.type === 'call_ended') {
    const callId = id('call_id');
    const conversationId = id('conversation_id');
    const callerId = id('caller_id');
    return callId && conversationId && callerId
      ? {
          kind: 'call',
          callId,
          conversationId,
          callerId,
          ended: data.type === 'call_ended',
        }
      : undefined;
  }
  const messageId = id('message_id');
  if (!messageId) return undefined;
  if (data.type === 'mention') {
    const serverId = id('server_id');
    const channelId = id('channel_id');
    return serverId && channelId
      ? { kind: 'mention', serverId, channelId, messageId }
      : undefined;
  }
  if (data.type === 'direct_message') {
    const conversationId = id('conversation_id');
    const authorId = id('author_id');
    return conversationId && authorId
      ? { kind: 'direct_message', conversationId, authorId, messageId }
      : undefined;
  }
  return undefined;
}

function parseSettings(text: string): PushSettings {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    throw new PushNotificationsError('unexpected_response');
  }
  if (!isRecord(value) || typeof value.push_enabled !== 'boolean')
    throw new PushNotificationsError('unexpected_response');
  return { pushEnabled: value.push_enabled };
}

function statusError(status: number) {
  if (status === 404) return new PushNotificationsError('unavailable');
  if (status === 401) return new PushNotificationsError('session_expired');
  if (status === 400) return new PushNotificationsError('invalid_request');
  return new PushNotificationsError('request_failed');
}

type Transport = Readonly<{ root: string; fetcher: typeof fetch }>;

/**
 * Send one bounded request with the current in-memory access token. The caller's login is
 * captured before I/O and checked afterwards, so a late response cannot settle work for a
 * different account. Gateway derives identity from the token; the body never names a user.
 */
async function send(
  transport: Transport,
  method: 'GET' | 'PUT' | 'DELETE',
  path: string,
  expectedStatus: 200 | 204,
  signal: AbortSignal,
  body?: unknown,
): Promise<string> {
  const session = getActiveSession();
  if (!session) throw new PushNotificationsError('session_expired');
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener('abort', cancel, { once: true });
  if (signal.aborted) cancel();
  const timer = setTimeout(cancel, REQUEST_TIMEOUT_MS);
  try {
    const response = await transport.fetcher(`${transport.root}${path}`, {
      method,
      cache: 'no-store',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${session.accessToken}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (response.status !== expectedStatus) throw statusError(response.status);
    const text = expectedStatus === 200 ? await response.text() : '';
    const current = getActiveSession()?.identity;
    if (
      current?.userId !== session.identity.userId ||
      current?.sessionId !== session.identity.sessionId
    )
      throw new PushNotificationsError('session_expired');
    if (controller.signal.aborted)
      throw new PushNotificationsError('request_failed');
    if (text.length > MAX_SETTINGS_BODY_CHARS)
      throw new PushNotificationsError('unexpected_response');
    return text;
  } catch (error) {
    if (error instanceof PushNotificationsError) throw error;
    throw new PushNotificationsError('request_failed');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

function devicePath(installationId: string) {
  if (!isPushInstallationId(installationId))
    throw new PushNotificationsError('invalid_request');
  return `/api/v1/notifications/push/devices/${encodeURIComponent(installationId)}`;
}

/** Gateway adapter for the four push-notifications-v1 routes under `/api/v1/notifications`. */
export function createGatewayPushNotificationsAdapter({
  apiBaseUrl,
  fetch: fetcher = globalThis.fetch,
}: {
  apiBaseUrl: string;
  fetch?: typeof fetch;
}): PushNotificationsAdapter {
  // A browser's `fetch` throws "Illegal invocation" when called as a method of
  // another object, so the transport holds a plain-call wrapper instead of it.
  const transport = {
    root: apiBaseUrl.replace(/\/$/, ''),
    fetcher: ((input, init) => fetcher(input, init)) as typeof fetch,
  };
  const settingsPath = '/api/v1/notifications/push/settings';
  return {
    async readSettings(signal) {
      return parseSettings(
        await send(transport, 'GET', settingsPath, 200, signal),
      );
    },
    async writeSettings(pushEnabled, signal) {
      return parseSettings(
        await send(transport, 'PUT', settingsPath, 200, signal, {
          push_enabled: pushEnabled,
        }),
      );
    },
    async registerDevice(installationId, platform, token, signal) {
      const path = devicePath(installationId);
      if (
        (platform !== 'android' && platform !== 'web') ||
        !deviceToken.test(token)
      )
        throw new PushNotificationsError('invalid_request');
      await send(transport, 'PUT', path, 204, signal, { platform, token });
    },
    async deleteDevice(installationId, signal) {
      await send(transport, 'DELETE', devicePath(installationId), 204, signal);
    },
  };
}

/**
 * Remove this installation's registration before the platform revokes its session.
 *
 * Logout must stay available when Notifications is slow, disabled (`404`) or unreachable, so
 * this waits at most a few seconds and never throws. That is safe because Notifications also
 * consumes `users.session_revoked.v1` and deletes every device bound to the revoked session;
 * the explicit delete only closes the window before that event is processed. It does not
 * guarantee that no notice already accepted by FCM is displayed afterwards.
 */
export async function deletePushDeviceBeforeLogout(
  adapter: PushNotificationsAdapter,
  installationId: string | undefined,
  timeoutMs = LOGOUT_DELETE_TIMEOUT_MS,
): Promise<void> {
  if (!installationId || !getActiveSession()) return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    await adapter.deleteDevice(installationId, controller.signal);
  } catch {
    // Best effort by contract: session revocation removes the device server-side.
  } finally {
    clearTimeout(timer);
  }
}
