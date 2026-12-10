import { describe, expect, it } from 'vitest';
import { parseVoiceEvent } from './voiceProtocol';

const self = '00000000-0000-4000-8000-000000000001';
const peer = '00000000-0000-4000-8000-000000000002';

function parse(value: unknown) {
  return parseVoiceEvent(JSON.stringify(value));
}

describe('voice wire protocol', () => {
  it('validates observer snapshots, initial request IDs, and withdrawals', () => {
    const roster = {
      type: 'voice_presence',
      server_id: self,
      channel_id: peer,
      request_id: self,
      participants: [],
    };
    expect(parse(roster)?.type).toBe('voice_presence');
    expect(parse({ ...roster, request_id: 'bad' })).toBeUndefined();
    expect(
      parse({
        ...roster,
        participants: [{ participant_id: self, user_id: 'bad' }],
      }),
    ).toBeUndefined();
    expect(
      parse({
        type: 'voice_unwatched',
        server_id: self,
        channel_id: peer,
        reason: 'access_revoked',
      })?.type,
    ).toBe('voice_unwatched');
    expect(
      parse({
        type: 'voice_unwatched',
        server_id: self,
        channel_id: peer,
        reason: 3,
      }),
    ).toBeUndefined();
  });
  it('accepts the directed signal and temporary room roster', () => {
    expect(
      parse({
        type: 'voice_participants',
        server_id: self,
        channel_id: peer,
        participants: [{ participant_id: self, user_id: peer }],
      })?.type,
    ).toBe('voice_participants');
    expect(
      parse({
        type: 'voice_signal',
        request_id: self,
        channel_id: peer,
        participant_id: self,
        target_id: peer,
        signal: {
          type: 'ice',
          candidate: '',
          sdp_mid: null,
          sdp_mline_index: null,
        },
      })?.type,
    ).toBe('voice_signal');
  });

  it('rejects invalid identifiers and oversized negotiation data', () => {
    expect(
      parse({ type: 'voice_joined', request_id: 'login-session' }),
    ).toBeUndefined();
    expect(
      parse({
        type: 'voice_signal',
        request_id: self,
        channel_id: peer,
        participant_id: self,
        target_id: peer,
        signal: { type: 'offer', sdp: 'x'.repeat(16385) },
      }),
    ).toBeUndefined();
    expect(parseVoiceEvent('{bad json')).toBeUndefined();
  });
});

it('validates microphone ACKs and boolean states in every roster', () => {
  const participant = { participant_id: self, user_id: peer, muted: true };
  const ack = {
    type: 'voice_microphone_set',
    request_id: self,
    channel_id: peer,
    participant,
  };
  expect(parse(ack)).toEqual(ack);
  expect(parse({ ...ack, request_id: 'bad' })).toBeUndefined();
  expect(parse({ ...ack, channel_id: 'bad' })).toBeUndefined();
  for (const muted of [undefined, null, 'true', 1]) {
    expect(
      parse({ ...ack, participant: { ...participant, muted } }),
    ).toBeUndefined();
  }
  for (const type of ['voice_participants', 'voice_presence']) {
    expect(
      parse({
        type,
        server_id: self,
        channel_id: peer,
        participants: [participant],
      })?.type,
    ).toBe(type);
    expect(
      parse({
        type,
        server_id: self,
        channel_id: peer,
        participants: [{ ...participant, muted: 'false' }],
      }),
    ).toBeUndefined();
  }
  expect(
    parse({
      type: 'voice_joined',
      request_id: self,
      server_id: self,
      channel_id: peer,
      participant: { ...participant, muted: 0 },
    }),
  ).toBeUndefined();
});

it.each([
  'voice_joined',
  'voice_microphone_set',
  'voice_participants',
  'voice_presence',
])('validates the complete pair in %s while retaining old clients', (type) => {
  const envelope = {
    type,
    request_id: self,
    channel_id: peer,
    server_id: self,
  };
  function event(state: object) {
    const participant = { participant_id: self, user_id: peer, ...state };
    return {
      ...envelope,
      ...(['voice_participants', 'voice_presence'].includes(type)
        ? { participants: [participant] }
        : { participant }),
    };
  }
  for (const state of [
    { muted: true, deafened: true },
    { muted: true, deafened: false },
    { muted: false },
  ]) {
    expect(parse(event(state))).toEqual(event(state));
  }
  for (const deafened of [null, 1, 'true', [], {}])
    expect(parse(event({ muted: true, deafened }))).toBeUndefined();
  expect(parse(event({ muted: false, deafened: true }))).toBeUndefined();
  expect(parse(event({ deafened: true }))).toBeUndefined();
});
