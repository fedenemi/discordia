import { isDirectId, object } from '../directMessages/protocol';
import { isVoiceSignal, type VoiceSignal } from '../voice/voiceProtocol';

export const callReasons = [
  'rejected',
  'cancelled',
  'hung_up',
  'no_answer',
  'disconnected',
  'transport_unavailable',
] as const;
export type PrivateCall = Readonly<{
  id: string;
  conversation_id: string;
  caller_id: string;
  callee_id: string;
  caller_endpoint: string;
  callee_endpoint: string | null;
  state: 'ringing' | 'active' | 'ended';
  revision: number;
  created_at: string;
  ring_deadline: string;
  ended_at: string | null;
  reason: (typeof callReasons)[number] | null;
}>;
export type CallCommand =
  | { type: 'call.start.v1'; request_id: string; conversation_id: string }
  | {
      type: 'call.accept.v1' | 'call.reject.v1' | 'call.end.v1';
      request_id: string;
      call_id: string;
    }
  | { type: 'call.sync.v1'; request_id: string; call_id?: string }
  | {
      type: 'call.signal.v1';
      request_id: string;
      call_id: string;
      signal: VoiceSignal;
    };
export type CallSignalEvent = {
  type: 'call.signal.v1';
  call_id: string;
  source_endpoint: string;
  target_endpoint: string;
  revision: number;
  signal: VoiceSignal;
};
export type CallEvent =
  | { type: 'call.ready.v1'; endpoint_id: string }
  | { type: 'call.state.v1'; call: PrivateCall }
  | { type: 'call.ack.v1'; request_id: string; call: PrivateCall | null }
  | { type: 'call.signal_ack.v1'; request_id: string; call_id: string }
  | { type: 'call.error.v1'; request_id?: string; code: string }
  | CallSignalEvent;

export class PrivateCallError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}
const invalid = () => new PrivateCallError('invalid_response');
const revision = (value: unknown) =>
  Number.isSafeInteger(value) && Number(value) >= 0;
const date = (value: unknown) =>
  typeof value === 'string' &&
  /(?:Z|\+00:00)$/.test(value) &&
  Number.isFinite(Date.parse(value));

/** Runtime validation keeps foreign users and impossible lifecycle combinations
 * out of the call owner. Backend authorization remains the actual access check.
 */
export function parsePrivateCall(raw: unknown, userId: string): PrivateCall {
  const row = object(raw);
  const ids = [
    'id',
    'conversation_id',
    'caller_id',
    'callee_id',
    'caller_endpoint',
  ];
  if (
    ids.some((key) => !isDirectId(row[key])) ||
    !revision(row.revision) ||
    row.caller_id === row.callee_id ||
    ![row.caller_id, row.callee_id].includes(userId) ||
    !(row.callee_endpoint === null || isDirectId(row.callee_endpoint)) ||
    !date(row.created_at) ||
    !date(row.ring_deadline) ||
    Date.parse(String(row.ring_deadline)) <=
      Date.parse(String(row.created_at)) ||
    !['ringing', 'active', 'ended'].includes(String(row.state))
  )
    throw invalid();
  if (row.state === 'active' && !isDirectId(row.callee_endpoint))
    throw invalid();
  if (
    row.state === 'ended'
      ? !date(row.ended_at) || !callReasons.includes(row.reason as never)
      : row.ended_at !== null || row.reason !== null
  )
    throw invalid();
  return row as PrivateCall;
}

/** Ignore other existing socket protocols; reject malformed call envelopes. SDP
 * and ICE share the maintained room validator and never enter persistent storage.
 */
export function parseCallEvent(
  raw: unknown,
  userId: string,
): CallEvent | undefined {
  const frame = object(raw);
  if (typeof frame.type !== 'string' || !frame.type.startsWith('call.')) return;
  if (frame.type === 'call.ready.v1' && isDirectId(frame.endpoint_id))
    return frame as CallEvent;
  if (frame.type === 'call.state.v1')
    return { type: frame.type, call: parsePrivateCall(frame.call, userId) };
  if (frame.type === 'call.ack.v1' && isDirectId(frame.request_id))
    return {
      type: frame.type,
      request_id: frame.request_id,
      call: frame.call === null ? null : parsePrivateCall(frame.call, userId),
    };
  if (
    frame.type === 'call.signal_ack.v1' &&
    isDirectId(frame.request_id) &&
    isDirectId(frame.call_id)
  )
    return frame as CallEvent;
  if (
    frame.type === 'call.signal.v1' &&
    isDirectId(frame.call_id) &&
    isDirectId(frame.source_endpoint) &&
    isDirectId(frame.target_endpoint) &&
    frame.source_endpoint !== frame.target_endpoint &&
    revision(frame.revision) &&
    isVoiceSignal(frame.signal)
  )
    return frame as CallSignalEvent;
  if (
    frame.type === 'call.error.v1' &&
    (frame.request_id === undefined || isDirectId(frame.request_id)) &&
    [
      'invalid_request',
      'not_found',
      'busy',
      'conflict',
      'unavailable',
      'delivery_unavailable',
    ].includes(String(frame.code))
  )
    return frame as CallEvent;
  throw invalid();
}
