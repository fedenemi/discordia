import { describe, expect, it, vi } from 'vitest';

import {
  createAudioSessions,
  keepsAudioWhenHidden,
  type AudioSessionWant,
} from './audioSessionModel';

const room: AudioSessionWant = { kind: 'room', text: 'sala', microphone: false };
const call: AudioSessionWant = { kind: 'call', text: 'llamada', microphone: true };
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

type Start = (token: string, microphone: boolean, text: string) => Promise<void>;

function fakeNative(start = vi.fn<Start>(async () => undefined)) {
  return { start, stop: vi.fn() };
}

describe('audio sessions', () => {
  it('holds nothing without the native module', () => {
    const sessions = createAudioSessions(undefined);
    sessions.sync(room);
    expect(sessions.held()).toBeUndefined();
  });

  it('counts a session as held only once Android confirmed it', async () => {
    const native = fakeNative();
    const sessions = createAudioSessions(native);
    sessions.sync(room);
    expect(sessions.held()).toBeUndefined();
    await settle();
    expect(native.start).toHaveBeenCalledWith('room-1', false, 'sala');
    expect(sessions.held()).toBe('room');
    expect(keepsAudioWhenHidden(sessions, 'room', 'background')).toBe(true);
    expect(keepsAudioWhenHidden(sessions, 'room', 'locked')).toBe(true);
    expect(keepsAudioWhenHidden(sessions, 'room', 'destroyed')).toBe(false);
    expect(keepsAudioWhenHidden(sessions, 'call', 'background')).toBe(false);
  });

  it('refreshes the same session and replaces a different one', async () => {
    const native = fakeNative();
    const sessions = createAudioSessions(native);
    sessions.sync(room);
    sessions.sync(room);
    sessions.sync({ ...room, microphone: true });
    await settle();
    expect(native.start).toHaveBeenCalledTimes(2);
    expect(native.start).toHaveBeenLastCalledWith('room-1', true, 'sala');
    expect(native.stop).not.toHaveBeenCalled();

    sessions.sync(call);
    expect(native.stop).toHaveBeenCalledWith('room-1');
    expect(sessions.held()).toBeUndefined();
    await settle();
    expect(native.start).toHaveBeenLastCalledWith('call-2', true, 'llamada');
    expect(sessions.held()).toBe('call');

    sessions.sync(undefined);
    expect(native.stop).toHaveBeenLastCalledWith('call-2');
    expect(sessions.held()).toBeUndefined();
  });

  it('holds nothing when Android refuses, and skips a start that was released', async () => {
    const refused = fakeNative(
      vi.fn<Start>(async () => Promise.reject(new Error('refused'))),
    );
    const sessions = createAudioSessions(refused);
    sessions.sync(room);
    await settle();
    expect(sessions.held()).toBeUndefined();

    const native = fakeNative();
    const released = createAudioSessions(native);
    released.sync(room);
    released.sync(undefined);
    await settle();
    expect(native.start).not.toHaveBeenCalled();
    expect(released.held()).toBeUndefined();
  });

  it('drops a held session whose refresh is refused', async () => {
    const start = vi
      .fn<Start>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('refused'));
    const sessions = createAudioSessions(fakeNative(start));
    sessions.sync(room);
    await settle();
    expect(sessions.held()).toBe('room');
    sessions.sync({ ...room, microphone: true });
    await settle();
    expect(sessions.held()).toBeUndefined();
  });
});
