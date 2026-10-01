import { describe, expect, it } from 'vitest';
import { parseVoiceEvent } from './voiceProtocol';

const self = '00000000-0000-4000-8000-000000000001';
const peer = '00000000-0000-4000-8000-000000000002';

function parse(value: unknown) {
  return parseVoiceEvent(JSON.stringify(value));
}

describe('voice wire protocol', () => {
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
