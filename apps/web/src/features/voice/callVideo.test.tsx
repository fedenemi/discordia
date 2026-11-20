import {
  clearActiveSession,
  setActiveSession,
  VOICE_VIDEO_STATE_CHANNEL,
  type PrivateCallSession,
  type PrivateCallVideoControls,
  type PrivateCallVideoView,
} from '@discordia/shared';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createCallAudio } from '../../platform/webrtc';
import { user } from '../../test/user';
import { CallView } from './Calls';

const USER = '30000000-0000-4000-8000-000000000001';
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

class FakeTrack extends EventTarget {
  readyState = 'live';
  enabled = true;
  stop = vi.fn();
  constructor(readonly kind: string) {
    super();
  }
}

function lane(kind: string, mid: string) {
  const sender = {
    track: null as FakeTrack | null,
    replaceTrack: vi.fn(async (track: FakeTrack | null) => {
      sender.track = track;
    }),
  };
  return {
    mid,
    direction: 'sendrecv',
    currentDirection: 'sendrecv',
    receiver: { track: { kind } },
    sender,
  };
}

class FakeChannel {
  label = VOICE_VIDEO_STATE_CHANNEL;
  ordered = true;
  maxRetransmits = null;
  maxPacketLifeTime = null;
  readyState = 'open';
  send = vi.fn();
  close = vi.fn();
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
}

class FakePeer {
  static last: FakePeer;
  connectionState = 'new';
  lanes = [lane('audio', '0')];
  channel = new FakeChannel();
  onicecandidate: unknown = null;
  ondatachannel: ((event: { channel: FakeChannel }) => void) | null = null;
  ontrack:
    | ((event: {
        track: FakeTrack;
        streams: unknown[];
        transceiver: { mid: string };
      }) => void)
    | null = null;
  onconnectionstatechange: (() => void) | null = null;
  addTrack = vi.fn();
  close = vi.fn();
  addTransceiver = vi.fn(() => {
    const next = lane('video', String(this.lanes.length));
    this.lanes.push(next);
    return next;
  });
  getTransceivers = () => this.lanes;
  createDataChannel = vi.fn(() => this.channel);
  constructor() {
    FakePeer.last = this;
  }
}

class FakeAudio {
  static last: FakeAudio;
  srcObject: unknown = null;
  play = vi.fn(async () => undefined);
  constructor() {
    FakeAudio.last = this;
  }
}

class FakeStream {
  constructor(readonly tracks: FakeTrack[] = []) {}
  getTracks = () => this.tracks;
  getAudioTracks = () => this.tracks.filter((track) => track.kind === 'audio');
  getVideoTracks = () => this.tracks.filter((track) => track.kind === 'video');
}

function stubBrowser(display = true) {
  const camera = new FakeTrack('video');
  const shared = new FakeTrack('video');
  const devices = {
    getUserMedia: vi.fn(async (wanted: { audio?: boolean }) =>
      wanted.audio
        ? new FakeStream([new FakeTrack('audio')])
        : new FakeStream([camera]),
    ),
    ...(display
      ? { getDisplayMedia: vi.fn(async () => new FakeStream([shared])) }
      : {}),
  };
  vi.stubGlobal('RTCPeerConnection', FakePeer);
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('MediaStream', FakeStream);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: devices,
  });
  return { camera, shared, devices };
}

async function openCall() {
  const events = {
    signal: new AbortController().signal,
    ice: vi.fn(),
    connected: vi.fn(),
    failed: vi.fn(),
  };
  const device = await createCallAudio(events);
  const video = device.video as PrivateCallVideoControls<FakeTrack>;
  return { device, video, peer: FakePeer.last, events };
}

beforeEach(() =>
  act(() =>
    setActiveSession({
      accessToken: 'a.b.c',
      tokenType: 'Bearer',
      accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
      sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      identity: { userId: USER, sessionId: 'x1', isStaff: false },
    }),
  ),
);
afterEach(() => {
  act(() => clearActiveSession());
  vi.unstubAllGlobals();
});

describe('browser call video', () => {
  it('offers lanes and a state channel, then shares camera and screen', async () => {
    const browser = stubBrowser();
    const { device, video, peer, events } = await openCall();
    device.prepare?.(true);
    expect(peer.addTransceiver).toHaveBeenCalledTimes(2);
    expect(peer.createDataChannel).toHaveBeenCalledWith(
      VOICE_VIDEO_STATE_CHANNEL,
      { ordered: true },
    );
    peer.connectionState = 'connected';
    peer.onconnectionstatechange?.();
    expect(events.connected).toHaveBeenCalled();
    expect(video.getSnapshot()).toMatchObject({
      available: true,
      kinds: ['camera', 'screen'],
    });

    video.toggle('camera');
    video.toggle('screen');
    await flush();
    expect(peer.lanes[1].sender.track).toBe(browser.camera);
    expect(peer.lanes[2].sender.track).toBe(browser.shared);
    peer.channel.onopen?.();
    expect(peer.channel.send).toHaveBeenLastCalledWith(
      '{"camera":true,"screen":true}',
    );

    // The browser's own "stop sharing" control ends the track.
    browser.shared.dispatchEvent(new Event('ended'));
    await flush();
    expect(video.getSnapshot().local.screen.status).toBe('off');
    expect(browser.shared.stop).toHaveBeenCalled();

    device.close();
    expect(browser.camera.stop).toHaveBeenCalled();
    expect(peer.close).toHaveBeenCalled();
  });

  it('answers with adopted lanes and shows remote video only when declared', async () => {
    stubBrowser(false);
    const { device, video, peer } = await openCall();
    device.prepare?.(false);
    expect(peer.createDataChannel).not.toHaveBeenCalled();
    peer.lanes.push(lane('video', '1'), lane('video', '2'));
    const remote = new FakeTrack('video');
    const voice = new FakeTrack('audio');
    peer.ontrack?.({ track: remote, streams: [], transceiver: { mid: '1' } });
    peer.ontrack?.({ track: voice, streams: [], transceiver: { mid: '0' } });
    expect(FakeAudio.last.srcObject).toBeInstanceOf(FakeStream);
    device.answering?.();

    const rejected = new FakeChannel();
    rejected.label = 'other';
    peer.ondatachannel?.({ channel: rejected });
    expect(rejected.close).toHaveBeenCalled();
    const state = new FakeChannel();
    peer.ondatachannel?.({ channel: state });
    peer.connectionState = 'connected';
    peer.onconnectionstatechange?.();
    expect(video.getSnapshot()).toMatchObject({
      available: true,
      kinds: ['camera'],
      remote: {},
    });
    state.onmessage?.({ data: '{"camera":true,"screen":false}' });
    expect(video.getSnapshot().remote).toEqual({ camera: remote });
    device.close();
  });
});

function view(patch: Partial<PrivateCallVideoView<FakeTrack>> = {}) {
  const off = { status: 'off', pending: false } as const;
  return {
    available: true,
    kinds: ['camera', 'screen'],
    local: { camera: off, screen: off },
    remote: {},
    ...patch,
  } as PrivateCallVideoView<FakeTrack>;
}

function callWith(video: PrivateCallVideoView<FakeTrack> | undefined) {
  const toggle = vi.fn();
  const state = {
    connection: 'ready',
    call: {
      id: 'c1',
      conversation_id: 'd1',
      caller_id: 'other',
      callee_id: USER,
      caller_endpoint: 'e1',
      callee_endpoint: 'e2',
      state: 'active',
      revision: 2,
      created_at: '2026-11-17T10:00:00Z',
      ring_deadline: '2026-11-17T10:01:00Z',
      ended_at: null,
      reason: null,
    },
    incoming: false,
    selected: true,
    pending: false,
    media: 'connected',
    muted: false,
    error: null,
  };
  const owner = {
    subscribe: () => () => undefined,
    getSnapshot: () => state,
    mute: vi.fn(),
    end: vi.fn(),
    video: () =>
      video && {
        subscribe: () => () => undefined,
        getSnapshot: () => video,
        toggle,
      },
  } as unknown as PrivateCallSession;
  return { owner, toggle };
}

const names = async () =>
  new Map([['other', { displayName: 'Beto', avatarUrl: null }]]);

describe('call video controls', () => {
  it('toggles each source and keeps an audio-only call compact', async () => {
    const { owner, toggle } = callWith(view());
    render(<CallView owner={owner} names={names} />);
    await user.click(screen.getByRole('button', { name: 'Encender cámara' }));
    await user.click(
      screen.getByRole('button', { name: 'Compartir pantalla' }),
    );
    expect(toggle).toHaveBeenNthCalledWith(1, 'camera');
    expect(toggle).toHaveBeenNthCalledWith(2, 'screen');
    expect(
      screen.queryByRole('group', { name: 'Video de la llamada' }),
    ).toBeNull();
  });

  it('hides the toggles when the call has no video', () => {
    const none = callWith(undefined);
    const { unmount } = render(<CallView owner={none.owner} names={names} />);
    expect(
      screen.queryByRole('button', { name: 'Encender cámara' }),
    ).toBeNull();
    unmount();
    const legacy = callWith(view({ available: false }));
    render(<CallView owner={legacy.owner} names={names} />);
    expect(
      screen.queryByRole('button', { name: 'Encender cámara' }),
    ).toBeNull();
  });

  it('shows remote and own video with the screen share large', async () => {
    vi.stubGlobal('MediaStream', FakeStream);
    const on = (track: FakeTrack) =>
      ({ status: 'on', pending: false, track }) as const;
    const { owner } = callWith(
      view({
        local: {
          camera: on(new FakeTrack('video')),
          screen: on(new FakeTrack('video')),
        },
        remote: {
          camera: new FakeTrack('video'),
          screen: new FakeTrack('video'),
        },
      }),
    );
    render(<CallView owner={owner} names={names} />);
    const main = await screen.findByLabelText('Pantalla de Beto');
    expect(main.closest('figure')).toHaveClass('call-tile--main');
    expect(screen.getByLabelText('Cámara de Beto')).toBeInTheDocument();
    expect(screen.getByLabelText('Tu cámara')).toHaveClass('is-mirrored');
    expect(screen.getByLabelText('Tu pantalla')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Apagar cámara' }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(
      screen.getByRole('button', { name: 'Dejar de compartir pantalla' }),
    ).toBeInTheDocument();
  });

  it('explains a refused camera, a cancelled share and a failed send', () => {
    const failed = (error: string, pending = false) =>
      ({ status: 'error', pending, error }) as never;
    const off = { status: 'off', pending: false } as const;
    const cases = [
      [
        { camera: failed('capture_failed'), screen: off },
        'No pudimos usar la cámara. Revisá los permisos del navegador.',
      ],
      [
        { camera: off, screen: failed('capture_failed') },
        'No se compartió la pantalla.',
      ],
      [
        { camera: off, screen: failed('publish_failed') },
        'No pudimos enviar el video.',
      ],
    ] as const;
    for (const [local, text] of cases) {
      const { owner } = callWith(view({ local }));
      const { unmount } = render(<CallView owner={owner} names={names} />);
      expect(screen.getByRole('status')).toHaveTextContent(text);
      unmount();
    }
  });

  it('disables a toggle while its capture dialog is open', () => {
    const { owner } = callWith(
      view({
        kinds: ['camera'],
        local: {
          camera: { status: 'starting', pending: true },
          screen: { status: 'off', pending: false },
        },
      }),
    );
    render(<CallView owner={owner} names={names} />);
    expect(
      screen.getByRole('button', { name: 'Encender cámara' }),
    ).toBeDisabled();
    expect(
      screen.queryByRole('button', { name: 'Compartir pantalla' }),
    ).toBeNull();
  });
});
