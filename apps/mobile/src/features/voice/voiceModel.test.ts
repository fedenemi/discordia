import type { PrivateCallView, VoiceRoomView } from '@discordia/shared';
import { describe, expect, it } from 'vitest';

import { audioLevel, iceSignal, statsReports } from '../../platform/webrtcModel';
import {
  audioSessionWant,
  callBarModel,
  liveAudio,
  liveAudioCue,
  nextSpeaking,
  sameSpeakers,
  voiceSeats,
  type VoiceSeat,
} from './voiceModel';

const participants = [
  { participant_id: 'p2', user_id: 'u2', muted: true, deafened: true },
  { participant_id: 'p1', user_id: 'u1', muted: false },
  { participant_id: 'p3', user_id: 'u3', can_speak: false },
];
const profiles = new Map([
  ['u1', { displayName: 'Zoe' }],
  ['u2', { displayName: 'Ana', avatarUrl: 'https://cdn.test/a.png' }],
]);

describe('voice seats', () => {
  it('puts the user first, then sorts by name with a fallback label', () => {
    const seats = voiceSeats(participants, 'p1', profiles);
    expect(seats.map(seat => seat.name)).toEqual(['Zoe', 'Ana', 'Participante']);
    expect(seats[0]).toMatchObject({ self: true, muted: false, canSpeak: true });
    expect(seats[1]).toMatchObject({ muted: true, deafened: true });
    expect(seats[2]).toMatchObject({ canSpeak: false });
  });
});

describe('speaking state', () => {
  const seats = voiceSeats(participants, 'p1', profiles);

  it('reads the own level under "self" and ignores muted seats', () => {
    const levels = new Map([
      ['self', 0.4],
      ['p2', 0.9],
    ]);
    const state = nextSpeaking(new Map(), seats, levels, 1000);
    expect(state.get('p1')?.speaking).toBe(true);
    // p2 is muted: a level reported for it must not light the ring.
    expect(state.get('p2')?.speaking).toBe(false);
    expect(state.get('p3')?.speaking).toBe(false);
  });

  it('holds briefly after silence and forgets seats that left', () => {
    const loud = nextSpeaking(new Map(), seats, new Map([['self', 0.4]]), 1000);
    const held = nextSpeaking(loud, seats, new Map([['self', 0]]), 1100);
    expect(held.get('p1')?.speaking).toBe(true);
    const released = nextSpeaking(held, seats, new Map([['self', 0]]), 1400);
    expect(released.get('p1')?.speaking).toBe(false);
    expect(sameSpeakers(loud, held)).toBe(true);
    expect(sameSpeakers(held, released)).toBe(false);

    const alone: VoiceSeat[] = seats.slice(0, 1);
    const shrunk = nextSpeaking(released, alone, new Map(), 1500);
    expect([...shrunk.keys()]).toEqual(['p1']);
    expect(sameSpeakers(released, shrunk)).toBe(false);
  });
});

const idleRoom: VoiceRoomView = { status: 'idle', participants: [], notice: null };

function call(overrides: Partial<PrivateCallView>): PrivateCallView {
  return {
    connection: 'ready',
    call: {
      id: 'c1',
      conversation_id: 'd1',
      caller_id: 'u1',
      callee_id: 'u2',
      caller_endpoint: 'e1',
      callee_endpoint: 'e2',
      state: 'active',
      revision: 2,
      created_at: '2026-11-17T10:00:00Z',
      ring_deadline: '2026-11-17T10:00:30Z',
      ended_at: null,
      reason: null,
    },
    incoming: false,
    selected: true,
    pending: false,
    media: 'connected',
    muted: false,
    error: null,
    ...overrides,
  };
}

describe('call bar', () => {
  it('is hidden with no room and no call, or while a call is only ringing in', () => {
    expect(callBarModel(idleRoom, undefined, undefined, '')).toBeUndefined();
    expect(
      callBarModel(idleRoom, undefined, call({ incoming: true }), 'Ana'),
    ).toBeUndefined();
  });

  it('describes a voice room with its microphone state', () => {
    const joining: VoiceRoomView = { ...idleRoom, status: 'joining' };
    expect(callBarModel(joining, 'general', undefined, '')).toMatchObject({
      kind: 'room',
      title: 'general',
      detail: 'Conectando…',
    });
    const joined: VoiceRoomView = {
      ...idleRoom,
      status: 'joined',
      microphone: { muted: true, trackAvailable: true, announcement: 'confirmed' },
    };
    expect(callBarModel(joined, undefined, undefined, '')).toMatchObject({
      title: 'Canal de voz',
      detail: 'Micrófono silenciado.',
      muted: true,
    });
  });

  it('prefers a private call and marks ended and foreign calls', () => {
    const joined: VoiceRoomView = { ...idleRoom, status: 'joined' };
    expect(callBarModel(joined, 'general', call({}), 'Ana')).toMatchObject({
      kind: 'call',
      title: 'Ana',
      detail: 'Llamada conectada',
      ended: false,
      own: true,
    });
    const elsewhere = callBarModel(idleRoom, undefined, call({ selected: false }), 'Ana');
    expect(elsewhere).toMatchObject({
      own: false,
      detail: 'Llamada en otro dispositivo',
    });
    const failed = callBarModel(
      idleRoom,
      undefined,
      call({ error: 'Se interrumpió la señalización. El audio se cerró.' }),
      'Ana',
    );
    expect(failed?.detail).toContain('señalización');
  });
});

describe('live audio cues', () => {
  it('ranks an own call above a room and ignores a call held elsewhere', () => {
    const joined: VoiceRoomView = { ...idleRoom, status: 'joined' };
    const joining: VoiceRoomView = { ...idleRoom, status: 'joining' };
    expect(liveAudio(idleRoom, undefined)).toBe('none');
    expect(liveAudio(joining, undefined)).toBe('pending');
    expect(liveAudio(joined, undefined)).toBe('live');
    expect(liveAudio(idleRoom, call({}))).toBe('live');
    expect(liveAudio(idleRoom, call({ selected: false }))).toBe('none');
    expect(liveAudio(joined, call({ selected: false }))).toBe('live');
  });

  it('asks for an audio session from the first moment of a join or an own call', () => {
    const joined: VoiceRoomView = { ...idleRoom, status: 'joined' };
    const joining: VoiceRoomView = { ...idleRoom, status: 'joining' };
    expect(audioSessionWant(idleRoom, 'sala', undefined, '', true)).toBeUndefined();
    expect(audioSessionWant(joining, 'sala', undefined, '', false)).toEqual({
      kind: 'room',
      text: 'En el canal de voz sala',
      microphone: false,
    });
    expect(audioSessionWant(joined, undefined, undefined, '', true)?.text).toBe(
      'En un canal de voz',
    );
    expect(audioSessionWant(joined, 'sala', call({}), 'Ana', true)).toEqual({
      kind: 'call',
      text: 'En llamada con Ana',
      microphone: true,
    });
    expect(audioSessionWant(idleRoom, 'sala', call({}), '', true)?.text).toBe(
      'En una llamada',
    );
    expect(
      audioSessionWant(joined, 'sala', call({ selected: false }), 'Ana', true),
    ).toMatchObject({ kind: 'room' });
  });

  it('cues only when audio really starts or stops', () => {
    expect(liveAudioCue('none', 'pending')).toBeUndefined();
    expect(liveAudioCue('pending', 'live')).toBe('joined');
    expect(liveAudioCue('live', 'live')).toBeUndefined();
    expect(liveAudioCue('live', 'none')).toBe('left');
    expect(liveAudioCue('pending', 'none')).toBeUndefined();
  });
});

describe('WebRTC mapping', () => {
  it('maps a candidate and the end of gathering to the wire shape', () => {
    expect(
      iceSignal({ candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 }),
    ).toEqual({
      type: 'ice',
      candidate: 'candidate:1',
      sdp_mid: '0',
      sdp_mline_index: 0,
    });
    expect(iceSignal(null)).toEqual({
      type: 'ice',
      candidate: '',
      sdp_mid: null,
      sdp_mline_index: null,
    });
  });

  it('finds audio levels in statistics of either shape', () => {
    const reports = [
      { type: 'inbound-rtp', kind: 'video', audioLevel: 0.9 },
      { type: 'inbound-rtp', kind: 'audio', audioLevel: 0.3 },
      { type: 'media-source', audioLevel: 0.1 },
    ];
    expect(audioLevel(reports, 'inbound-rtp')).toBe(0.3);
    expect(audioLevel(reports, 'media-source')).toBe(0.1);
    expect(audioLevel([{ type: 'candidate-pair' }], 'inbound-rtp')).toBeUndefined();

    const asMap = new Map(reports.map((report, index) => [`r${index}`, report]));
    expect(statsReports(asMap)).toHaveLength(3);
    expect(statsReports(reports.map(report => ['id', report]))).toEqual(reports);
    expect(statsReports(undefined)).toEqual([]);
  });
});
