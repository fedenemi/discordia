import { describe, expect, it, vi } from 'vitest';
import {
  reserveVoiceVideoSlots,
  negotiatedVoiceVideoSlots,
  prepareVoiceVideoAnswer,
  parseVoiceVideoState,
  isVoiceVideoStateChannel,
  replaceVoiceVideoTrack,
  voiceVideoKindForMid,
  VoiceVideoSource,
  type VoiceVideoSlot,
} from './voiceVideo';

class Track extends EventTarget {
  kind = 'video';
  readyState = 'live';
  stop = vi.fn(() => {
    this.readyState = 'ended';
  });
}

function capture(...tracks: Track[]) {
  return {
    getTracks: () => tracks,
    onEnded: (listener: () => void) => {
      tracks[0]?.addEventListener('ended', listener);
      return () => tracks[0]?.removeEventListener('ended', listener);
    },
    release: vi.fn(),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function slot(): VoiceVideoSlot<Track> {
  const sender = {
    track: null as Track | null,
    replaceTrack: vi.fn(async (track: Track | null) => {
      sender.track = track;
    }),
  };
  return {
    mid: 'camera-mid',
    currentDirection: 'sendrecv',
    receiver: { track: { kind: 'video' } },
    sender,
  };
}

describe('negotiated camera and screen slots', () => {
  it('reserves sending on the answerer without touching its audio direction or capturing a device', () => {
    const lane = (kind: string, mid: string | null) => ({
      mid,
      direction: 'recvonly',
      receiver: { track: { kind } },
    });
    const audio = lane('audio', '0');
    const camera = lane('video', '1');
    const screen = lane('video', '2');
    expect(
      prepareVoiceVideoAnswer({
        getTransceivers: () => [audio, camera, screen],
      }),
    ).toEqual({ camera, screen });
    expect(camera.direction).toBe('sendrecv');
    expect(screen.direction).toBe('sendrecv');
    expect(audio.direction).toBe('recvonly');
    expect(
      prepareVoiceVideoAnswer({ getTransceivers: () => [audio] }),
    ).toBeUndefined();
  });
  it('requires a versioned, ordered, fully reliable state channel on either platform', () => {
    const channel = {
      label: 'discordia.video-state.v1',
      ordered: true,
      maxRetransmits: null,
      maxPacketLifeTime: null,
    };
    expect(isVoiceVideoStateChannel(channel)).toBe(true);
    expect(
      isVoiceVideoStateChannel({
        ...channel,
        maxRetransmits: -1,
        maxPacketLifeTime: -1,
      }),
    ).toBe(true);
    expect(isVoiceVideoStateChannel({ ...channel, maxRetransmits: -2 })).toBe(
      false,
    );
    expect(
      isVoiceVideoStateChannel({ label: channel.label, ordered: true }),
    ).toBe(true);
    expect(
      isVoiceVideoStateChannel({ ...channel, label: 'another-contract' }),
    ).toBe(false);
    expect(isVoiceVideoStateChannel({ ...channel, ordered: false })).toBe(
      false,
    );
    expect(isVoiceVideoStateChannel({ ...channel, maxRetransmits: 0 })).toBe(
      false,
    );
    expect(isVoiceVideoStateChannel({ ...channel, maxPacketLifeTime: 0 })).toBe(
      false,
    );
  });
  it('accepts only bounded absolute state, without identity or additional fields', () => {
    expect(parseVoiceVideoState('{"camera":true,"screen":false}')).toEqual({
      camera: true,
      screen: false,
    });
    expect(parseVoiceVideoState('{"camera":false,"screen":false}')).toEqual({
      camera: false,
      screen: false,
    });
    for (const raw of [
      null,
      new ArrayBuffer(1),
      '{',
      '[]',
      'null',
      '0',
      '{"camera":true}',
      '{"camera":1,"screen":false}',
      '{"camera":false,"screen":true,"user_id":"forged"}',
      ' '.repeat(65),
    ])
      expect(parseVoiceVideoState(raw)).toBeUndefined();
  });
  it('adopts only the offer-associated lanes, including a listen-only answerer', () => {
    const lane = (kind: string, mid: string | null) => ({
      mid,
      receiver: { track: { kind } },
    });
    const audio = lane('audio', 'voice');
    const camera = lane('video', 'picture');
    const screen = lane('video', 'presentation');
    const localUnassociated = lane('audio', null);
    expect(
      negotiatedVoiceVideoSlots({
        getTransceivers: () => [localUnassociated, audio, camera, screen],
      }),
    ).toEqual({ camera, screen });
    for (const lanes of [
      [audio],
      [audio, camera],
      [audio, screen, camera, lane('video', 'extra')],
      [camera, audio, screen],
      [audio, camera, lane('video', 'picture')],
    ])
      expect(
        negotiatedVoiceVideoSlots({ getTransceivers: () => lanes }),
      ).toBeUndefined();
  });
  it('reserves separate send/receive lanes in the same order on either platform', () => {
    const addTransceiver = vi
      .fn()
      .mockReturnValueOnce({ mid: null })
      .mockReturnValueOnce({ mid: null });
    const slots = reserveVoiceVideoSlots({ addTransceiver });
    expect(addTransceiver.mock.calls).toEqual([
      ['video', { direction: 'sendrecv' }],
      ['video', { direction: 'sendrecv' }],
    ]);
    expect(slots.camera).not.toBe(slots.screen);
  });

  it('maps nonnumeric negotiated MIDs and rejects missing, foreign and ambiguous ones', () => {
    const slots = {
      camera: { mid: 'picture' },
      screen: { mid: 'presentation' },
    };
    expect(voiceVideoKindForMid(slots, 'picture')).toBe('camera');
    expect(voiceVideoKindForMid(slots, 'presentation')).toBe('screen');
    for (const mid of [null, '', 'audio', 'another-peer'])
      expect(voiceVideoKindForMid(slots, mid)).toBeUndefined();
    expect(
      voiceVideoKindForMid(
        { camera: { mid: null }, screen: { mid: null } },
        null,
      ),
    ).toBeUndefined();
    expect(
      voiceVideoKindForMid(
        { camera: { mid: 'same' }, screen: { mid: 'same' } },
        'same',
      ),
    ).toBeUndefined();
  });

  it('replaces/detaches video while preserving the separate audio and screen senders', async () => {
    const camera = slot();
    const screen = slot();
    const audio = { track: new Track(), replaceTrack: vi.fn() };
    audio.track.kind = 'audio';
    const track = new Track();
    await replaceVoiceVideoTrack(camera, track);
    expect(camera.sender.track).toBe(track);
    await replaceVoiceVideoTrack(camera, null);
    expect(camera.sender.track).toBeNull();
    expect(audio.track.readyState).toBe('live');
    expect(audio.replaceTrack).not.toHaveBeenCalled();
    expect(screen.sender.replaceTrack).not.toHaveBeenCalled();
  });

  it.each([null, 'recvonly', 'inactive', 'stopped'])(
    'rejects an unnegotiated sending direction %s',
    async (direction) => {
      const lane = { ...slot(), currentDirection: direction };
      await expect(replaceVoiceVideoTrack(lane, new Track())).rejects.toThrow(
        'video_not_negotiated',
      );
      expect(lane.sender.replaceTrack).not.toHaveBeenCalled();
    },
  );

  it('rejects audio slots, audio captures, ended tracks and a legacy answer without video', async () => {
    const audioSlot = { ...slot(), receiver: { track: { kind: 'audio' } } };
    await expect(replaceVoiceVideoTrack(audioSlot, null)).rejects.toThrow(
      'video_wrong_slot',
    );
    expect(audioSlot.sender.replaceTrack).not.toHaveBeenCalled();
    const lane = slot();
    const audio = new Track();
    audio.kind = 'audio';
    await expect(replaceVoiceVideoTrack(lane, audio)).rejects.toThrow();
    const ended = new Track();
    ended.stop();
    await expect(replaceVoiceVideoTrack(lane, ended)).rejects.toThrow();
    await expect(
      replaceVoiceVideoTrack({ ...lane, mid: null }, new Track()),
    ).rejects.toThrow();
    expect(lane.sender.replaceTrack).not.toHaveBeenCalled();
  });

  it('detects the native resolved no-op and retains an ordinary replacement rejection', async () => {
    const lane = slot();
    vi.mocked(lane.sender.replaceTrack).mockResolvedValueOnce();
    await expect(replaceVoiceVideoTrack(lane, new Track())).rejects.toThrow(
      'video_replacement_failed',
    );
    vi.mocked(lane.sender.replaceTrack).mockRejectedValueOnce(
      new Error('codec envelope'),
    );
    await expect(replaceVoiceVideoTrack(lane, new Track())).rejects.toThrow(
      'codec envelope',
    );
  });
});

describe('one video source per admitted call', () => {
  it('captures only on explicit start, stops the track before detach and releases its container once', async () => {
    const lane = slot();
    const source = new VoiceVideoSource<Track>(
      (track) => replaceVoiceVideoTrack(lane, track),
      vi.fn(),
    );
    const track = new Track();
    const acquired = capture(track);
    const request = vi.fn(async () => acquired);
    expect(source.snapshot).toMatchObject({ status: 'off', pending: false });
    expect(request).not.toHaveBeenCalled();
    expect(await source.start(request)).toBe(true);
    expect(source.snapshot).toMatchObject({ status: 'on', track });
    expect(await source.start(request)).toBe(false);
    source.stop();
    expect(track.readyState).toBe('ended');
    expect(acquired.release).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(lane.sender.track).toBeNull());
    source.close();
    expect(acquired.release).toHaveBeenCalledOnce();
  });

  it('lets camera and screen coexist and stopping camera leaves screen alive', async () => {
    const camera = new VoiceVideoSource<Track>(vi.fn(), vi.fn());
    const screen = new VoiceVideoSource<Track>(vi.fn(), vi.fn());
    const cameraTrack = new Track();
    const screenTrack = new Track();
    expect(await camera.start(async () => capture(cameraTrack))).toBe(true);
    expect(await screen.start(async () => capture(screenTrack))).toBe(true);
    camera.stop();
    expect(cameraTrack.readyState).toBe('ended');
    expect(screenTrack.readyState).toBe('live');
    expect(screen.snapshot.status).toBe('on');
    screen.close();
  });

  it('treats denial/cancellation as a source error and allows explicit retry', async () => {
    const publish = vi.fn();
    const source = new VoiceVideoSource<Track>(publish, vi.fn());
    expect(
      await source.start(async () => {
        throw new Error('permission denied');
      }),
    ).toBe(false);
    expect(source.snapshot).toMatchObject({
      status: 'error',
      error: 'capture_failed',
    });
    expect(publish).not.toHaveBeenCalled();
    expect(await source.start(async () => capture(new Track()))).toBe(true);
    source.close();
  });

  it.each(['stop', 'close'] as const)(
    'releases capture returning after %s and permits no stale publication',
    async (action) => {
      const publish = vi.fn();
      const changes = vi.fn();
      const source = new VoiceVideoSource<Track>(publish, changes);
      const pending = deferred<ReturnType<typeof capture>>();
      const started = source.start(() => pending.promise);
      source[action]();
      const afterStop = changes.mock.calls.length;
      const acquired = capture(new Track());
      pending.resolve(acquired);
      expect(await started).toBe(false);
      expect(acquired.getTracks()[0].stop).toHaveBeenCalledOnce();
      expect(acquired.release).toHaveBeenCalledOnce();
      expect(publish.mock.calls.every(([track]) => track === null)).toBe(true);
      expect(source.snapshot).toMatchObject({
        status: 'off',
        pending: false,
        track: undefined,
      });
      if (action === 'close') {
        expect(changes).toHaveBeenCalledTimes(afterStop);
        const retry = vi.fn();
        expect(await source.start(retry)).toBe(false);
        expect(retry).not.toHaveBeenCalled();
      }
    },
  );

  it('bounds an OS capture prompt even after it is cancelled locally', async () => {
    const source = new VoiceVideoSource<Track>(vi.fn(), vi.fn());
    const pending = deferred<ReturnType<typeof capture>>();
    const request = vi.fn(() => pending.promise);
    const first = source.start(request);
    expect(await source.start(request)).toBe(false);
    source.stop();
    expect(await source.start(request)).toBe(false);
    expect(request).toHaveBeenCalledOnce();
    pending.resolve(capture(new Track()));
    await first;
    expect(await source.start(async () => capture(new Track()))).toBe(true);
    source.close();
  });

  it.each(['empty', 'audio', 'mixed', 'ended'])(
    'releases all tracks of an invalid %s capture',
    async (kind) => {
      const track = new Track();
      const other = new Track();
      if (kind === 'audio' || kind === 'mixed') track.kind = 'audio';
      if (kind === 'ended') track.stop();
      const acquired = capture(
        ...(kind === 'empty'
          ? []
          : kind === 'mixed'
            ? [track, other]
            : [track]),
      );
      const publish = vi.fn();
      const source = new VoiceVideoSource<Track>(publish, vi.fn());
      expect(await source.start(async () => acquired)).toBe(false);
      expect(source.snapshot.error).toBe('invalid_capture');
      expect(acquired.release).toHaveBeenCalledOnce();
      for (const item of acquired.getTracks())
        expect(item.readyState).toBe('ended');
      expect(publish).not.toHaveBeenCalled();
      source.close();
    },
  );

  it('stops a source that ends externally and removes its old listener', async () => {
    const source = new VoiceVideoSource<Track>(vi.fn(), vi.fn());
    const first = new Track();
    const remove = vi.spyOn(first, 'removeEventListener');
    await source.start(async () => capture(first));
    first.dispatchEvent(new Event('ended'));
    expect(source.snapshot.track).toBeUndefined();
    expect(remove).toHaveBeenCalledWith('ended', expect.any(Function));
    const next = new Track();
    await source.start(async () => capture(next));
    first.dispatchEvent(new Event('ended'));
    expect(source.snapshot.track).toBe(next);
    source.close();
  });

  it('stops capture when publication fails, including a native resolved no-op', async () => {
    const lane = slot();
    vi.mocked(lane.sender.replaceTrack).mockResolvedValueOnce();
    const source = new VoiceVideoSource<Track>(
      (track) => replaceVoiceVideoTrack(lane, track),
      vi.fn(),
    );
    const acquired = capture(new Track());
    expect(await source.start(async () => acquired)).toBe(false);
    expect(source.snapshot).toMatchObject({
      status: 'error',
      error: 'publish_failed',
      track: undefined,
    });
    expect(acquired.getTracks()[0].readyState).toBe('ended');
    expect(acquired.release).toHaveBeenCalledOnce();
    source.close();
  });

  it('stops privacy-sensitive capture immediately while a sender replacement is pending', async () => {
    const pending = deferred<void>();
    const publish = vi.fn().mockImplementationOnce(() => pending.promise);
    const source = new VoiceVideoSource<Track>(publish, vi.fn());
    const acquired = capture(new Track());
    const started = source.start(async () => acquired);
    await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce());
    source.close();
    expect(acquired.getTracks()[0].readyState).toBe('ended');
    pending.resolve();
    expect(await started).toBe(false);
    await vi.waitFor(() => expect(publish).toHaveBeenLastCalledWith(null));
    expect(source.snapshot.status).toBe('off');
  });

  it('orders a pending detach before a newer track and reports failed detach without reviving capture', async () => {
    const pending = deferred<void>();
    const publish = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(() => pending.promise);
    const source = new VoiceVideoSource<Track>(publish, vi.fn());
    await source.start(async () => capture(new Track()));
    source.stop();
    await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(2));
    const next = new Track();
    const started = source.start(async () => capture(next));
    pending.reject(new Error('detach failed'));
    expect(await started).toBe(true);
    expect(publish.mock.calls.map(([track]) => track)).toEqual([
      expect.any(Track),
      null,
      next,
    ]);
    publish.mockRejectedValueOnce(new Error('detach failed'));
    source.stop();
    await vi.waitFor(() =>
      expect(source.snapshot.error).toBe('publish_failed'),
    );
    expect(next.readyState).toBe('ended');
    source.close();
  });
});
