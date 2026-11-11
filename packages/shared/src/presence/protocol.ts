/** Public effective presence only. Manual preferences never enter observations. */
export type PresenceStatus = 'online' | 'idle' | 'do_not_disturb' | 'offline';
export type ActivityPreference = 'automatic' | 'do_not_disturb' | 'invisible';
export const isActivityPreference = (
  value: unknown,
): value is ActivityPreference =>
  value === 'automatic' || value === 'do_not_disturb' || value === 'invisible';
export const isPresenceId = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

export type PresenceCommand =
  | { type: 'presence.heartbeat.v1'; active: boolean }
  | {
      type: 'presence.subscribe.v1';
      subscription_id: string;
      user_ids: string[];
    }
  | { type: 'presence.unsubscribe.v1'; subscription_id: string };
export type PresenceFrame =
  | { type: 'connected' }
  | {
      type: 'presence.heartbeat_ack.v1';
      heartbeat_interval_seconds: number;
      lease_timeout_seconds: number;
      idle_timeout_seconds: number;
    }
  | { type: 'presence.unsubscribed.v1'; subscription_id: string }
  | { type: 'presence.error.v1'; code: string }
  | {
      type:
        | 'presence.snapshot.v1'
        | 'presence.changed.v1'
        | 'presence.unavailable.v1';
      subscription_id: string;
      sequence: string;
      statuses: { user_id: string; status: PresenceStatus }[];
    };
export type PresenceConnection = {
  send(command: PresenceCommand): void;
  close(): void;
};
export type PresenceListener = {
  frame(frame: PresenceFrame): void;
  closed(): void;
};
export type PresenceAdapter = {
  connect(listener: PresenceListener, signal: AbortSignal): PresenceConnection;
};

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid presence frame');
  return value as Record<string, unknown>;
}
const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

/** Reject malformed presence controls while ignoring unrelated /ws capabilities. */
export function parsePresenceFrame(value: unknown): PresenceFrame | null {
  const frame = record(value);
  if (frame.type === 'connected') return { type: 'connected' };
  if (typeof frame.type !== 'string' || !frame.type.startsWith('presence.'))
    return null;
  if (frame.type === 'presence.heartbeat_ack.v1') return parseHeartbeat(frame);
  if (frame.type === 'presence.error.v1') return parseError(frame);
  if (!isPresenceId(frame.subscription_id))
    throw new Error('Invalid subscription');
  if (frame.type === 'presence.unsubscribed.v1')
    return {
      type: frame.type,
      subscription_id: frame.subscription_id.toLowerCase(),
    };
  if (
    ![
      'presence.snapshot.v1',
      'presence.changed.v1',
      'presence.unavailable.v1',
    ].includes(frame.type) ||
    typeof frame.sequence !== 'string' ||
    !/^[1-9][0-9]*$/.test(frame.sequence) ||
    frame.sequence.length > 128
  )
    throw new Error('Invalid presence sequence');
  const statuses =
    frame.type === 'presence.unavailable.v1'
      ? []
      : parseStatuses(frame.statuses);
  return {
    type: frame.type as
      | 'presence.snapshot.v1'
      | 'presence.changed.v1'
      | 'presence.unavailable.v1',
    subscription_id: frame.subscription_id.toLowerCase(),
    sequence: frame.sequence,
    statuses,
  };
}

function parseError(frame: Record<string, unknown>): PresenceFrame {
  if (
    typeof frame.code !== 'string' ||
    !['invalid_payload', 'limit_exceeded', 'conflict', 'unavailable'].includes(
      frame.code,
    )
  )
    throw new Error('Invalid presence error');
  return { type: 'presence.error.v1', code: frame.code };
}

function parseHeartbeat(frame: Record<string, unknown>): PresenceFrame {
  const interval = frame.heartbeat_interval_seconds;
  const lease = frame.lease_timeout_seconds;
  const idle = frame.idle_timeout_seconds;
  if (
    !positive(interval) ||
    !positive(lease) ||
    !positive(idle) ||
    interval >= lease ||
    interval > 2_147_483
  )
    throw new Error('Invalid heartbeat timing');
  return {
    type: 'presence.heartbeat_ack.v1',
    heartbeat_interval_seconds: interval,
    lease_timeout_seconds: lease,
    idle_timeout_seconds: idle,
  };
}

function parseStatuses(
  value: unknown,
): { user_id: string; status: PresenceStatus }[] {
  if (!Array.isArray(value) || value.length > 50)
    throw new Error('Invalid statuses');
  const seen = new Set<string>();
  return value.map((item) => {
    const row = record(item);
    if (
      !isPresenceId(row.user_id) ||
      typeof row.status !== 'string' ||
      !['online', 'idle', 'do_not_disturb', 'offline'].includes(
        String(row.status),
      )
    )
      throw new Error('Invalid status');
    const id = row.user_id.toLowerCase();
    if (seen.has(id)) throw new Error('Duplicate status');
    seen.add(id);
    return { user_id: id, status: row.status as PresenceStatus };
  });
}
