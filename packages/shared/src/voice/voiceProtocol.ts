/** Wire shapes shared by Web and Android; Communications remains authoritative. */
export type VoiceParticipant = Readonly<{
  participant_id: string;
  user_id: string;
  muted?: boolean;
  deafened?: boolean;
  can_speak?: boolean;
}>;

export type VoiceSignal =
  | Readonly<{ type: 'offer' | 'answer'; sdp: string }>
  | Readonly<{
      type: 'ice';
      candidate: string;
      sdp_mid?: string | null;
      sdp_mline_index?: number | null;
    }>;

export type VoiceEvent =
  | Readonly<{ type: 'connected' }>
  | Readonly<{
      type: 'voice_microphone_set';
      request_id: string;
      channel_id: string;
      participant: VoiceParticipant & Readonly<{ muted: boolean }>;
    }>
  | Readonly<{
      type: 'voice_joined';
      request_id: string;
      server_id: string;
      channel_id: string;
      participant: VoiceParticipant;
    }>
  | Readonly<{
      type: 'voice_participants';
      server_id: string;
      channel_id: string;
      participants: readonly VoiceParticipant[];
    }>
  | Readonly<{
      type: 'voice_presence';
      server_id: string;
      channel_id: string;
      request_id?: string;
      participants: readonly VoiceParticipant[];
    }>
  | Readonly<{
      type: 'voice_unwatched';
      server_id: string;
      channel_id: string;
      request_id?: string;
      reason: string;
    }>
  | Readonly<{
      type: 'voice_left';
      participant_id: string;
      reason: string;
    }>
  | Readonly<{
      type: 'voice_signal';
      request_id: string;
      channel_id: string;
      participant_id: string;
      target_id: string;
      signal: VoiceSignal;
    }>
  | Readonly<{ type: 'error'; request_id: string | null; code: string }>;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function id(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value);
}

function participant(value: unknown): value is VoiceParticipant {
  return (
    record(value) &&
    id(value.participant_id) &&
    id(value.user_id) &&
    (value.muted === undefined || typeof value.muted === 'boolean') &&
    (value.deafened === undefined || typeof value.deafened === 'boolean') &&
    (value.deafened !== true || value.muted === true) &&
    (value.can_speak === undefined || typeof value.can_speak === 'boolean')
  );
}

export function isVoiceSignal(value: unknown): value is VoiceSignal {
  if (!record(value)) return false;
  if (value.type === 'offer' || value.type === 'answer') {
    return (
      typeof value.sdp === 'string' &&
      value.sdp.length > 0 &&
      value.sdp.length <= 16384
    );
  }
  if (value.type !== 'ice' || typeof value.candidate !== 'string') return false;
  if (value.candidate.length > 4096) return false;
  const mid = value.sdp_mid;
  const index = value.sdp_mline_index;
  return (
    (mid === undefined ||
      mid === null ||
      (typeof mid === 'string' && mid.length <= 256)) &&
    (index === undefined ||
      index === null ||
      (Number.isInteger(index) && Number(index) >= 0 && Number(index) <= 255))
  );
}

/** Room and observer snapshots share the same participant validation and replacement shape. */
function parseRoster(value: Record<string, unknown>): VoiceEvent | undefined {
  if (
    !id(value.server_id) ||
    !id(value.channel_id) ||
    !Array.isArray(value.participants)
  )
    return;
  if (value.request_id !== undefined && !id(value.request_id)) return;
  if (!value.participants.every(participant)) return;
  if (
    new Set(value.participants.map((p) => p.participant_id)).size !==
    value.participants.length
  )
    return;
  return value as VoiceEvent;
}

function parseRecord(value: Record<string, unknown>): VoiceEvent | undefined {
  if (value.type === 'voice_microphone_set') {
    if (
      !id(value.request_id) ||
      !id(value.channel_id) ||
      !participant(value.participant) ||
      typeof value.participant.muted !== 'boolean'
    )
      return;
    return value as VoiceEvent;
  }
  if (value.type === 'voice_joined') {
    if (
      !id(value.request_id) ||
      !id(value.server_id) ||
      !id(value.channel_id) ||
      !participant(value.participant)
    )
      return;
    return value as VoiceEvent;
  }
  if (value.type === 'voice_participants' || value.type === 'voice_presence')
    return parseRoster(value);
  if (value.type === 'voice_unwatched') {
    if (!id(value.server_id) || !id(value.channel_id)) return;
    if (value.request_id !== undefined && !id(value.request_id)) return;
    if (typeof value.reason !== 'string') return;
    return value as VoiceEvent;
  }
  if (value.type === 'voice_left') {
    if (!id(value.participant_id) || typeof value.reason !== 'string') return;
    return value as VoiceEvent;
  }
  if (value.type === 'voice_signal') {
    if (
      !id(value.request_id) ||
      !id(value.channel_id) ||
      !id(value.participant_id) ||
      !id(value.target_id) ||
      !isVoiceSignal(value.signal)
    )
      return;
    return value as VoiceEvent;
  }
  if (value.type === 'error') {
    if (value.request_id !== null && !id(value.request_id)) return;
    if (typeof value.code !== 'string') return;
    return value as VoiceEvent;
  }
}

/** Reject malformed server envelopes before they reach WebRTC or the UI. */
export function parseVoiceEvent(raw: unknown): VoiceEvent | undefined {
  if (typeof raw !== 'string') return;
  try {
    const value: unknown = JSON.parse(raw);
    if (!record(value)) return;
    return value.type === 'connected'
      ? { type: 'connected' }
      : parseRecord(value);
  } catch {
    return;
  }
}
