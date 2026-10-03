import type { UnreadLiveControl } from './unreadLive';

export const MAX_FRAME_BYTES = 8 * 1024;
export const MAX_SCOPES_PER_COMMAND = 100;
export const MAX_ACTIVE_SCOPES = 500;
export const COMMAND_TIMEOUT_MS = 4_000;
export const COMMAND_RETRIES = [250, 1_000, 4_000] as const;
export const TRANSPORT_TIMEOUT_MS = 4_000;

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const counterPattern = /^(0|[1-9][0-9]*)$/;
const maxCounter = 9_223_372_036_854_775_807n;
const recoveryReasons = new Set([
  'source_gap',
  'queue_reset',
  'overflow',
  'publisher_stale',
  'provider_unavailable',
]);
const errorCodes = new Set([
  'invalid_scope',
  'scope_limit',
  'provider_unavailable',
  'feed_unavailable',
  'bad_request',
]);

export type SocketFactory = (url: string, accessToken: string) => WebSocket;
export type ParsedControl = UnreadLiveControl | 'connected' | 'unknown';
export type WireCommand = Readonly<
  Record<string, unknown> & { request_id: string }
>;

/** Each request keeps its ID and payload for three bounded retries; terminal errors settle it. */
export type PendingCommand = {
  command: WireCommand;
  kind: 'subscribe' | 'unsubscribe';
  requestedIds: readonly string[];
  generation: string;
  deniedIds: Set<string>;
  terminalErrorSeen: boolean;
  retryIndex: number;
  timeout?: ReturnType<typeof setTimeout>;
  retry?: ReturnType<typeof setTimeout>;
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
) {
  const keys = Object.keys(value);
  return (
    required.every((key) => Object.prototype.hasOwnProperty.call(value, key)) &&
    keys.every((key) => required.includes(key) || optional.includes(key))
  );
}

export function validUuid(value: unknown): value is string {
  return typeof value === 'string' && uuidPattern.test(value);
}

export function validCounter(value: unknown): value is string {
  // Counters stay canonical decimal strings; BigInt range checks and later
  // comparisons avoid losing precision through Number.
  return (
    typeof value === 'string' &&
    counterPattern.test(value) &&
    BigInt(value) <= maxCounter
  );
}

function validPositiveCounter(value: unknown): value is string {
  return validCounter(value) && value !== '0';
}

export function validIds(
  value: unknown,
  allowEmpty = false,
): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_SCOPES_PER_COMMAND &&
    (allowEmpty || value.length > 0) &&
    value.every(validUuid) &&
    new Set(value).size === value.length
  );
}

export function utf8Length(value: string): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const point = value.codePointAt(index)!;
    if (point > 0xffff) index += 1;
    bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
  }
  return bytes;
}

export function parseControl(value: unknown): ParsedControl {
  // Known frame types use strict schemas and malformed known frames throw.
  // Unknown types are harmless. Counters stay decimal strings so callers use
  // BigInt for ordering.
  if (!isRecord(value) || typeof value.type !== 'string') return 'unknown';
  if (value.type === 'connected')
    return hasExactKeys(value, ['type']) ? 'connected' : 'unknown';
  if (!value.type.startsWith('notification.')) return 'unknown';
  if (
    value.type === 'notification.ready.v1' ||
    value.type === 'notification.unsubscribed.v1'
  )
    return parseScopeListControl(value);
  if (
    value.type === 'notification.invalidate.v1' ||
    value.type === 'notification.scope_revoked.v1'
  )
    return parseStateControl(value);
  if (value.type === 'notification.recovery_required.v1')
    return parseRecoveryControl(value);
  if (value.type === 'notification.heartbeat.v1')
    return parseHeartbeatControl(value);
  if (value.type === 'notification.error.v1') return parseErrorControl(value);
  return 'unknown';
}

function parseScopeListControl(value: Record<string, unknown>) {
  const valid =
    hasExactKeys(value, [
      'type',
      'request_id',
      'subscription_id',
      'generation',
      'server_ids',
    ]) &&
    validUuid(value.request_id) &&
    validUuid(value.subscription_id) &&
    validCounter(value.generation) &&
    validIds(value.server_ids);
  if (!valid) return malformedControl();
  return value as unknown as UnreadLiveControl;
}

function parseStateControl(value: Record<string, unknown>) {
  const valid =
    hasExactKeys(value, [
      'type',
      'subscription_id',
      'server_id',
      'delivery_seq',
    ]) &&
    validUuid(value.subscription_id) &&
    validUuid(value.server_id) &&
    validPositiveCounter(value.delivery_seq);
  if (!valid) return malformedControl();
  return value as unknown as UnreadLiveControl;
}

function parseRecoveryControl(value: Record<string, unknown>) {
  const base = ['type', 'subscription_id', 'reason', 'delivery_seq'];
  const all = hasExactKeys(value, [...base, 'all']);
  const scoped = hasExactKeys(value, [...base, 'server_ids']);
  const valid =
    (all || scoped) &&
    validUuid(value.subscription_id) &&
    typeof value.reason === 'string' &&
    recoveryReasons.has(value.reason) &&
    validPositiveCounter(value.delivery_seq) &&
    (!all || value.all === true) &&
    (!scoped || validIds(value.server_ids));
  if (!valid) return malformedControl();
  return value as unknown as UnreadLiveControl;
}

function parseHeartbeatControl(value: Record<string, unknown>) {
  const valid =
    hasExactKeys(value, [
      'type',
      'subscription_id',
      'publisher_epoch',
      'heartbeat_seq',
      'delivery_seq',
      'healthy',
    ]) &&
    validUuid(value.subscription_id) &&
    validUuid(value.publisher_epoch) &&
    validPositiveCounter(value.heartbeat_seq) &&
    validCounter(value.delivery_seq) &&
    typeof value.healthy === 'boolean';
  if (!valid) return malformedControl();
  return value as unknown as UnreadLiveControl;
}

function parseErrorControl(value: Record<string, unknown>) {
  const exact = hasExactKeys(
    value,
    ['type', 'request_id', 'code', 'retryable'],
    ['server_id'],
  );
  const valid =
    exact &&
    validUuid(value.request_id) &&
    typeof value.code === 'string' &&
    errorCodes.has(value.code) &&
    typeof value.retryable === 'boolean' &&
    (value.code === 'invalid_scope'
      ? validUuid(value.server_id)
      : value.server_id === undefined);
  if (!valid) return malformedControl();
  return value as unknown as UnreadLiveControl;
}

function malformedControl(): never {
  throw new Error('Malformed notification control');
}

export function socketUrl(apiBaseUrl: string): string {
  const url = new URL('/ws', apiBaseUrl);
  if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol === 'http:') url.protocol = 'ws:';
  return url.toString();
}

export function secureUuid(): string {
  const crypto = globalThis.crypto;
  if (crypto?.randomUUID) return crypto.randomUUID();
  if (!crypto?.getRandomValues)
    throw new Error('A secure UUID generator is required');
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
