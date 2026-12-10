import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  VoiceMicrophone,
  voiceMicrophoneFeedback,
  voiceParticipantMicrophoneLabel,
} from './voiceMicrophone';
import type { VoiceEvent } from './voiceProtocol';

function fixture(initialMuted = false, initialDeafened = false) {
  const track = { enabled: true, readyState: 'live' };
  const commands: Record<string, unknown>[] = [];
  const send = vi.fn((command: Record<string, unknown>) => {
    commands.push(command);
    return true;
  });
  const getTracks = vi.fn(() => [track]);
  const changed = vi.fn();
  const control = new VoiceMicrophone({
    initialMuted,
    initialDeafened,
    channelId: 'channel',
    getTracks,
    send,
    newRequestId: () => crypto.randomUUID(),
    onChange: changed,
  });
  control.prepare();
  control.admitted({
    participant_id: 'self',
    user_id: 'user',
    muted: initialMuted,
    deafened: initialDeafened,
  });
  function ack(
    overrides: Partial<
      Extract<VoiceEvent, { type: 'voice_microphone_set' }>
    > = {},
  ) {
    const command = commands.at(-1)!;
    return {
      type: 'voice_microphone_set' as const,
      request_id: String(command.request_id),
      channel_id: 'channel',
      participant: {
        participant_id: 'self',
        user_id: 'user',
        muted: command.muted as boolean,
        deafened: command.deafened as boolean,
      },
      ...overrides,
    };
  }
  return { control, track, commands, send, getTracks, changed, ack };
}
afterEach(() => vi.useRealTimers());

describe('own microphone state', () => {
  it('changes tracks before transport, then confirms the exact accepted state', () => {
    const f = fixture();
    f.send.mockImplementation((command) => {
      expect(f.track.enabled).toBe(false);
      f.commands.push(command);
      return true;
    });
    f.control.setMuted(true);
    expect(f.commands[0]).toMatchObject({
      type: 'voice_set_microphone',
      participant_id: 'self',
      muted: true,
    });
    expect(f.control.snapshot.announcement).toBe('pending');
    expect(voiceMicrophoneFeedback(f.control.snapshot)).toContain('Avisando');
    f.control.accept(f.ack());
    expect(f.control.snapshot).toMatchObject({
      muted: true,
      announcement: 'confirmed',
    });
    f.send.mockImplementation((command) => {
      f.commands.push(command);
      return true;
    });
    f.control.setMuted(false);
    expect(f.track.enabled).toBe(true);
    f.control.accept(f.ack());
    expect(f.control.snapshot).toMatchObject({
      muted: false,
      announcement: 'confirmed',
    });
    f.control.close();
  });

  it('ignores rapid duplicate actions, wrong ACKs, and old participation', () => {
    const f = fixture();
    f.control.setMuted(true);
    f.control.setMuted(false);
    expect(f.commands).toHaveLength(1);
    for (const overrides of [
      { request_id: 'old' },
      { channel_id: 'other' },
      {
        participant: { participant_id: 'other', user_id: 'user', muted: true },
      },
      {
        participant: { participant_id: 'self', user_id: 'other', muted: true },
      },
      {
        participant: { participant_id: 'self', user_id: 'user', muted: false },
      },
    ])
      f.control.accept(f.ack(overrides));
    expect(f.control.snapshot.announcement).toBe('pending');
    f.control.close();
    f.control.accept(f.ack());
    f.control.setMuted(false);
    expect(f.commands).toHaveLength(1);
    expect(f.track.enabled).toBe(false);
  });

  it('keeps silence after a lost ACK; an absolute retry ignores old replies', () => {
    vi.useFakeTimers();
    const f = fixture();
    f.control.setMuted(true);
    const oldAck = f.ack();
    vi.advanceTimersByTime(10_000);
    expect(f.track.enabled).toBe(false);
    expect(f.control.snapshot.announcement).toBe('error');
    f.control.setMuted(true);
    expect(f.commands).toHaveLength(2);
    expect(f.commands[1].request_id).not.toBe(f.commands[0].request_id);
    f.control.accept(oldAck);
    expect(f.control.handleError(oldAck.request_id)).toBe(true);
    expect(f.control.snapshot.announcement).toBe('pending');
    f.control.accept(f.ack());
    expect(f.control.snapshot.announcement).toBe('confirmed');
    expect(f.control.handleError('foreign-request')).toBe(false);
    f.control.close();
  });

  it.each(['closed', 'throws', 'rejected'])(
    'never unmutes after %s transport',
    (outcome) => {
      const f = fixture();
      if (outcome === 'closed') f.send.mockReturnValue(false);
      if (outcome === 'throws')
        f.send.mockImplementation(() => {
          throw new Error('closed');
        });
      f.control.setMuted(true);
      if (outcome === 'rejected')
        f.control.handleError(String(f.commands[0].request_id));
      expect(f.track.enabled).toBe(false);
      expect(f.control.snapshot.announcement).toBe('error');
      expect(voiceMicrophoneFeedback(f.control.snapshot)).toContain(
        'Silenciado'.toLowerCase(),
      );
      f.control.close();
    },
  );

  it('refuses absent or ended tracks and does not claim active capture', () => {
    const f = fixture(true);
    expect(f.track.enabled).toBe(false);
    f.getTracks.mockReturnValue([]);
    f.control.setMuted(false);
    expect(f.commands).toHaveLength(0);
    expect(f.control.snapshot.muted).toBe(true);
    expect(voiceMicrophoneFeedback(f.control.snapshot)).toContain(
      'no está disponible',
    );
    f.getTracks.mockReturnValue([f.track]);
    f.track.readyState = 'ended';
    f.control.setMuted(false);
    expect(f.commands).toHaveLength(0);
    f.control.close();
  });

  it('does not invent confirmed state when the service omits muted', () => {
    const f = fixture();
    f.control.admitted({ participant_id: 'self', user_id: 'user' });
    expect(f.control.snapshot.announcement).toBe('error');
    expect(
      voiceParticipantMicrophoneLabel({
        participant_id: 'peer',
        user_id: 'other',
      }),
    ).toContain('no disponible');
    expect(
      voiceParticipantMicrophoneLabel({
        participant_id: 'peer',
        user_id: 'other',
        muted: true,
      }),
    ).toBe('Micrófono silenciado');
    f.control.close();
  });

  it('cancels the pending deadline on exit', () => {
    vi.useFakeTimers();
    const f = fixture();
    f.control.setMuted(true);
    f.control.close();
    const calls = f.changed.mock.calls.length;
    vi.advanceTimersByTime(20_000);
    expect(f.changed).toHaveBeenCalledTimes(calls);
  });
});

it.each(['ack', 'error', 'timeout'])(
  'silences immediately during pending unmute and announces it after %s',
  (outcome) => {
    vi.useFakeTimers();
    const f = fixture(true);
    f.control.setMuted(false);
    const unmuteAck = f.ack();
    expect(f.track.enabled).toBe(true);
    f.control.setMuted(true);
    expect(f.track.enabled).toBe(false);
    expect(f.control.snapshot).toMatchObject({
      muted: true,
      announcement: 'pending',
    });
    expect(f.commands).toHaveLength(1);
    if (outcome === 'ack') f.control.accept(unmuteAck);
    else if (outcome === 'error') f.control.handleError(unmuteAck.request_id);
    else vi.advanceTimersByTime(10_000);
    expect(f.commands).toHaveLength(2);
    expect(f.commands[1]).toMatchObject({
      type: 'voice_set_microphone',
      muted: true,
    });
    expect(f.track.enabled).toBe(false);
    expect(f.control.snapshot.announcement).toBe('pending');
    f.control.accept(unmuteAck);
    expect(f.control.snapshot.announcement).toBe('pending');
    f.control.accept(f.ack());
    expect(f.control.snapshot).toMatchObject({
      muted: true,
      announcement: 'confirmed',
    });
    f.control.close();
  },
);

it('never publishes queued microphone work after leaving', () => {
  vi.useFakeTimers();
  const f = fixture(true);
  f.control.setMuted(false);
  const ack = f.ack();
  f.control.setMuted(true);
  f.control.close();
  f.control.accept(ack);
  vi.advanceTimersByTime(20_000);
  expect(f.commands).toHaveLength(1);
  expect(f.track.enabled).toBe(false);
});

it('keeps a listener muted across a late unmute rejection and restored capability', () => {
  const f = fixture(true);
  f.control.setMuted(false);
  const request = String(f.commands.at(-1)!.request_id);
  f.control.setCanSpeak(false);
  expect(f.track.enabled).toBe(false);
  expect(f.control.handleError(request)).toBe(true);
  f.control.accept(f.ack());
  expect(f.control.snapshot.muted).toBe(true);
  f.control.setMuted(false);
  expect(f.track.enabled).toBe(false);
  f.control.setCanSpeak(true);
  expect(f.track.enabled).toBe(false);
  expect(f.control.snapshot.muted).toBe(true);
});

it.each(['ack', 'error', 'timeout'])(
  'coalesces both audio choices after %s without undoing local silence',
  (outcome) => {
    vi.useFakeTimers();
    const f = fixture(true);
    f.control.setMuted(false);
    const unmute = f.ack();
    f.control.setDeafened(true);
    f.control.setDeafened(false);
    f.control.setDeafened(true);
    expect(f.track.enabled).toBe(false);
    expect(f.commands).toHaveLength(1);
    expect(f.control.snapshot).toMatchObject({
      muted: true,
      deafened: true,
      announcement: 'pending',
    });
    if (outcome === 'ack') f.control.accept(unmute);
    else if (outcome === 'error') f.control.handleError(unmute.request_id);
    else vi.advanceTimersByTime(10_000);
    expect(f.commands).toHaveLength(2);
    expect(f.commands[1]).toMatchObject({ muted: true, deafened: true });
    const correct = f.ack();
    f.control.accept({
      ...correct,
      participant: { ...correct.participant, deafened: false },
    });
    f.control.accept({
      ...correct,
      participant: { ...correct.participant, deafened: undefined },
    });
    f.control.accept(unmute);
    expect(f.control.snapshot.announcement).toBe('pending');
    f.control.accept(correct);
    expect(f.control.snapshot.announcement).toBe('confirmed');
    expect(f.track.enabled).toBe(false);
    f.control.setDeafened(false);
    expect(f.control.snapshot).toMatchObject({ muted: true, deafened: false });
    f.control.accept(f.ack());
    f.control.setMuted(false);
    expect(f.control.snapshot).toMatchObject({ muted: false, deafened: false });
    expect(f.track.enabled).toBe(true);
    f.control.close();
  },
);

it('preserves deafening on failed announcement, explicit retry and speech loss', () => {
  vi.useFakeTimers();
  const f = fixture();
  f.control.setDeafened(true);
  const old = f.ack();
  f.control.setCanSpeak(false);
  expect(f.control.snapshot.announcement).toBe('pending');
  vi.advanceTimersByTime(10_000);
  expect(f.control.snapshot).toMatchObject({
    deafened: true,
    muted: true,
    announcement: 'error',
  });
  f.getTracks.mockReturnValue([]);
  f.control.setMuted(true);
  expect(f.commands.at(-1)).toMatchObject({ deafened: true, muted: true });
  f.control.accept(old);
  expect(f.control.snapshot.announcement).toBe('pending');
  f.control.accept(f.ack());
  f.control.setDeafened(false);
  expect(f.control.snapshot).toMatchObject({
    deafened: false,
    muted: true,
    trackAvailable: false,
  });
  f.control.accept(f.ack());
  f.control.setMuted(false);
  expect(f.control.snapshot.muted).toBe(true);
  f.control.close();
});

it('cannot revive a departed participation through an old deafening ACK or timer', () => {
  vi.useFakeTimers();
  const f = fixture();
  f.control.setDeafened(true);
  const ack = f.ack();
  f.control.setDeafened(false);
  f.control.close();
  f.control.accept(ack);
  f.control.setDeafened(true);
  vi.advanceTimersByTime(20_000);
  expect(f.commands).toHaveLength(1);
  expect(f.control.snapshot.announcement).toBe('idle');
});

it('keeps mute-only commands and ACKs usable with an older service', () => {
  const f = fixture();
  f.control.admitted({ participant_id: 'self', user_id: 'user', muted: false });
  f.control.setMuted(true);
  expect(f.commands[0]).not.toHaveProperty('deafened');
  f.control.accept(f.ack());
  expect(f.control.snapshot.announcement).toBe('confirmed');
  f.control.close();
});
