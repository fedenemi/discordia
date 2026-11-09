import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import type { MediaStreamTrack, RTCRtpTransceiver } from 'react-native-webrtc';
import {
  clearActiveSession,
  getActiveSession,
  setActiveSession,
  type VoiceVideoTrack,
  type VoiceVideoSlot,
} from '@discordia/shared';
import { MobileVoiceRoom, type MobileVoiceSnapshot } from './mobileVoiceRoom';

const native = vi.hoisted(() => ({
  permission: vi.fn(),
  capture: vi.fn(),
  display: vi.fn(),
  visibility: vi.fn(),
}));
vi.mock('./nativeVoiceVisibility', () => ({
  loadNativeVoiceVisibility: native.visibility,
}));

it('accepts the installed native track and transceiver types at the shared media boundary', () => {
  expectTypeOf<MediaStreamTrack>().toExtend<VoiceVideoTrack>();
  expectTypeOf<RTCRtpTransceiver>().toExtend<VoiceVideoSlot<MediaStreamTrack>>();
});
vi.mock('react-native', () => ({
  Platform: { OS: 'android' },
  PermissionsAndroid: {
    request: native.permission,
    PERMISSIONS: {
      RECORD_AUDIO: 'android.permission.RECORD_AUDIO',
      CAMERA: 'android.permission.CAMERA',
    },
    RESULTS: { GRANTED: 'granted' },
  },
}));
vi.mock('expo-crypto', async () => ({
  randomUUID: (await import('node:crypto')).randomUUID,
}));
vi.mock('react-native-webrtc', () => ({
  RTCPeerConnection: FakePeer,
  mediaDevices: { getUserMedia: native.capture, getDisplayMedia: native.display },
}));

const server = '123e4567-e89b-42d3-a456-426614174000';
const channel = '123e4567-e89b-42d3-a456-426614174001';
const alice = '123e4567-e89b-42d3-a456-426614174002';
const bob = '123e4567-e89b-42d3-a456-426614174003';
const sockets: FakeSocket[] = [];
const peers: FakePeer[] = [];
const rooms: MobileVoiceRoom[] = [];
const track = {
  id: 'microphone',
  kind: 'audio',
  enabled: true,
  readyState: 'live',
  stop: vi.fn(),
};
const stream = {
  getTracks: () => [track],
  getAudioTracks: () => [track],
  release: vi.fn(),
};

class FakeSocket extends EventTarget {
  static OPEN = 1;
  readyState = 1;
  sent: Record<string, unknown>[] = [];
  constructor(
    readonly url: string,
    readonly protocols: string[],
    readonly options: unknown,
  ) {
    super();
    sockets.push(this);
  }
  send(raw: string) {
    this.sent.push(JSON.parse(raw));
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
  receive(value: Record<string, unknown>) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) }));
  }
}

class FakeVideoStateChannel {
  readyState = 'open';
  ordered = true;
  maxRetransmits: number | null | undefined = null;
  maxPacketLifeTime: number | null | undefined = null;
  onopen?: () => void;
  onmessage?: (event: { data: unknown }) => void;
  onclose?: () => void;
  onerror?: () => void;
  send = vi.fn();
  close = vi.fn();
  constructor(readonly label: string) {}
}

class FakePeer {
  connectionState = 'new';
  signalingState = 'stable';
  remoteDescription: { type: string; sdp: string } | null = null;
  ontrack?: (event: unknown) => void;
  receivers: { track: { kind: string; enabled: boolean } }[] = [];
  getReceivers = () => this.receivers;
  onicecandidate?: (event: unknown) => void;
  onconnectionstatechange?: () => void;
  addTrack = vi.fn();
  addTransceiver = vi.fn();
  sender = {
    track,
    getStats: vi.fn().mockResolvedValue(new Map()),
    replaceTrack: vi.fn().mockResolvedValue(undefined),
  };
  getSenders = () => [this.sender];
  createDataChannel = vi.fn((label: string) => new FakeVideoStateChannel(label));
  ondatachannel?: (event: { channel: FakeVideoStateChannel }) => void;
  getTransceivers = () => [];
  addIceCandidate = vi.fn().mockResolvedValue(undefined);
  createOffer = vi.fn().mockResolvedValue({ type: 'offer', sdp: 'offer-sdp' });
  createAnswer = vi.fn().mockResolvedValue({ type: 'answer', sdp: 'answer-sdp' });
  close = vi.fn(() => {
    this.connectionState = 'closed';
  });
  constructor(readonly config: unknown) {
    peers.push(this);
  }
  async setLocalDescription(description: { type: string }) {
    this.signalingState = description.type === 'offer' ? 'have-local-offer' : 'stable';
  }
  async setRemoteDescription(description: { type: string; sdp: string }) {
    this.remoteDescription = description;
    this.signalingState = description.type === 'offer' ? 'have-remote-offer' : 'stable';
  }
}

function authenticate(expiry = '2099-01-01T00:00:00Z') {
  setActiveSession({
    accessToken: 'memory-access',
    accessTokenExpiresAt: expiry,
    refreshToken: 'secure-refresh',
    tokenType: 'Bearer',
    sessionExpiresAt: '2099-01-01T00:00:00Z',
    identity: { userId: alice, sessionId: server, isStaff: false },
  });
}

function createRoom() {
  const states: MobileVoiceSnapshot[] = [];
  const refresh = vi.fn(async () => {
    authenticate();
  });
  const room = new MobileVoiceRoom({
    apiBaseUrl: 'https://gateway.example.test',
    serverId: server,
    channelId: channel,
    refreshSession: refresh,
    onChange: state => states.push(state),
  });
  rooms.push(room);
  return { room, states, refresh };
}

async function settle() {
  for (let i = 0; i < 40; i++) await Promise.resolve();
}

async function admit(self = alice, canSpeak = true) {
  const socket = sockets.at(-1)!;
  socket.receive({ type: 'connected' });
  await settle();
  socket.receive({
    type: 'voice_joined',
    request_id: socket.sent[0].request_id,
    server_id: server,
    channel_id: channel,
    participant: {
      participant_id: self,
      user_id: alice,
      muted: canSpeak ? socket.sent[0].muted : true,
      can_speak: canSpeak,
    },
  });
  await settle();
  return socket;
}

async function roster(socket: FakeSocket, ids = [alice, bob]) {
  socket.receive({
    type: 'voice_participants',
    server_id: server,
    channel_id: channel,
    participants: ids.map(id => ({ participant_id: id, user_id: alice })),
  });
  await settle();
}

async function signal(
  socket: FakeSocket,
  value: unknown,
  self = alice,
  sender = bob,
  request = channel,
) {
  socket.receive({
    type: 'voice_signal',
    request_id: request,
    channel_id: channel,
    participant_id: sender,
    target_id: self,
    signal: value,
  });
  await settle();
}

beforeEach(() => {
  vi.clearAllMocks();
  sockets.length = peers.length = rooms.length = 0;
  track.enabled = true;
  track.readyState = 'live';
  native.permission.mockResolvedValue('granted');
  native.visibility.mockResolvedValue(null);
  native.capture.mockResolvedValue(stream);
  authenticate();
  vi.stubGlobal('WebSocket', FakeSocket);
});

it('adopts the offerer state channel, accepting native unset limits and rejecting unreliable channels', async () => {
  const { room, states } = createRoom();
  await room.join();
  const socket = await admit(bob);
  await roster(socket);
  const peer = peers[0];
  expect(peer.addTransceiver).not.toHaveBeenCalled();
  expect(peer.createDataChannel).not.toHaveBeenCalled();
  const foreign = new FakeVideoStateChannel('other-contract');
  peer.ondatachannel?.({ channel: foreign });
  expect(foreign.close).toHaveBeenCalledOnce();
  const unreliable = new FakeVideoStateChannel('discordia.video-state.v1');
  unreliable.maxRetransmits = 0;
  peer.ondatachannel?.({ channel: unreliable });
  expect(unreliable.close).toHaveBeenCalledOnce();
  const unordered = new FakeVideoStateChannel('discordia.video-state.v1');
  unordered.ordered = false;
  peer.ondatachannel?.({ channel: unordered });
  expect(unordered.close).toHaveBeenCalledOnce();
  const data = new FakeVideoStateChannel('discordia.video-state.v1');
  data.maxPacketLifeTime = data.maxRetransmits = -1;
  peer.ondatachannel?.({ channel: data });
  expect(data.send).toHaveBeenCalledOnce();
  data.onopen?.();
  expect(data.send).toHaveBeenCalledWith('{"camera":false,"screen":false}');
  data.onmessage?.({ data: '{"camera":true,"screen":true}' });
  data.onerror?.();
  expect(states.at(-1)?.status).toBe('joined');
  expect(track.stop).not.toHaveBeenCalled();
  room.leave();
  const writes = data.send.mock.calls.length;
  data.onopen?.();
  expect(data.send).toHaveBeenCalledTimes(writes);
});
afterEach(() => {
  rooms.forEach(room => room.close());
  clearActiveSession();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Android voice room', () => {
  it('preserves a visible permission dialog but closes on native stop, including a pending camera request', async () => {
    let hidden!: () => void;
    const remove = vi.fn();
    const visibility = {
      isVisible: vi.fn(() => true),
      addListener: vi.fn((_: string, callback: () => void) => {
        hidden = callback;
        return { remove };
      }),
    };
    native.visibility.mockResolvedValue(visibility);
    const { room, states } = createRoom();
    await room.join();
    await admit();
    expect(room.isNativeVisible()).toBe(true);
    let grant!: (value: string) => void;
    native.permission.mockReturnValue(
      new Promise(resolve => {
        grant = resolve;
      }),
    );
    room.setCamera(true);
    expect(states.at(-1)?.video.camera.pending).toBe(true);
    visibility.isVisible.mockReturnValue(false);
    hidden();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledOnce();
    expect(room.isNativeVisible()).toBe(false);
    grant('granted');
    await settle();
    expect(native.capture).toHaveBeenCalledOnce(); // The microphone only.
    expect(states.at(-1)?.status).toBe('idle');
  });

  it('requires admission for camera and tears down video without ending login', async () => {
    const { room, states } = createRoom();
    room.setCamera(true);
    expect(native.capture).not.toHaveBeenCalled();
    await room.join();
    const socket = await admit();
    const video = Object.assign(new EventTarget(), {
      kind: 'video',
      readyState: 'live',
      stop: vi.fn(),
    });
    const camera = {
      getTracks: () => [video],
      getVideoTracks: () => [video],
      release: vi.fn(),
      toURL: () => 'camera-preview',
    };
    native.capture.mockResolvedValue(camera);
    room.setCamera(true);
    await settle();
    expect(states.at(-1)?.video.localCameraUrl).toBe('camera-preview');
    room.setCamera(false);
    expect(video.stop).toHaveBeenCalledOnce();
    expect(track.stop).not.toHaveBeenCalled();
    expect(states.at(-1)?.status).toBe('joined');
    expect(socket.readyState).toBe(1);
    room.leave();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(getActiveSession()).toBeDefined();
  });

  it('allows an admitted listener to choose camera without capturing microphone audio', async () => {
    const { room, states } = createRoom();
    await room.join();
    await admit(alice, false);
    const video = Object.assign(new EventTarget(), {
      kind: 'video',
      readyState: 'live',
      stop: vi.fn(),
    });
    native.capture.mockResolvedValue({
      getTracks: () => [video],
      getVideoTracks: () => [video],
      release: vi.fn(),
      toURL: () => 'video-only',
    });
    room.setCamera(true);
    await settle();
    expect(native.capture).toHaveBeenCalledOnce();
    expect(native.capture).toHaveBeenCalledWith(
      expect.objectContaining({ audio: false }),
    );
    expect(states.at(-1)?.video.camera.status).toBe('on');
    expect(states.at(-1)?.microphone.canSpeak).toBe(false);
    room.close();
    expect(video.stop).toHaveBeenCalledOnce();
  });

  it('does not transmit an offer that finishes after closing and retrying', async () => {
    const first = createRoom();
    await first.room.join();
    const socket = await admit(bob);
    await roster(socket);
    let finish!: (value: { type: string; sdp: string }) => void;
    peers[0].createAnswer.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );
    const answering = signal(socket, { type: 'offer', sdp: 'pending-offer' }, bob, alice);
    await vi.waitFor(() => expect(peers[0].createAnswer).toHaveBeenCalled());
    first.room.close();
    const second = createRoom();
    await second.room.join();
    await admit();
    finish({ type: 'answer', sdp: 'old-answer' });
    await answering;
    await settle();
    expect(socket.sent.some(item => item.type === 'voice_signal')).toBe(false);
    expect(sockets[1].sent.some(item => item.type === 'voice_signal')).toBe(false);
  });
  it('uses access-token headers and waits for room admission after connected', async () => {
    const { room, states } = createRoom();
    expect(native.permission).not.toHaveBeenCalled();
    await room.join();
    expect(native.capture).not.toHaveBeenCalled();
    expect(sockets[0].url).toBe('wss://gateway.example.test/ws');
    expect(sockets[0].options).toEqual({
      headers: { Authorization: 'Bearer memory-access' },
    });
    expect(sockets[0].protocols).toEqual([]);
    expect(sockets[0].sent).toEqual([]);
    sockets[0].receive({ type: 'connected' });
    await settle();
    expect(states.at(-1)?.status).toBe('connecting');
    await admit();
    expect(states.at(-1)?.status).toBe('joined');
    expect(native.capture).toHaveBeenCalledWith({ audio: true, video: false });
    expect(sockets[0].sent.filter(command => command.type === 'voice_join')).toHaveLength(
      1,
    );
  });

  it('does not capture and closes the admitted socket after microphone denial', async () => {
    native.permission.mockResolvedValueOnce('never_ask_again');
    const { room, states } = createRoom();
    await room.join();
    await admit();
    expect(states.at(-1)?.error).toContain('Ajustes');
    expect(native.capture).not.toHaveBeenCalled();
    expect(sockets[0].readyState).toBe(3);
  });

  it('ignores a permission granted after leaving', async () => {
    let grant!: (value: string) => void;
    native.permission.mockReturnValueOnce(
      new Promise<string>(resolve => {
        grant = resolve;
      }),
    );
    const { room } = createRoom();
    await room.join();
    const admitting = admit();
    await vi.waitFor(() => expect(grant).toBeTypeOf('function'));
    room.close();
    grant('granted');
    await admitting;
    expect(native.capture).not.toHaveBeenCalled();
    expect(sockets[0].readyState).toBe(3);
  });

  it('stops and releases capture that completes after leaving', async () => {
    let capture!: (value: typeof stream) => void;
    native.capture.mockReturnValueOnce(
      new Promise(resolve => {
        capture = resolve;
      }),
    );
    const { room } = createRoom();
    await room.join();
    const admitting = admit();
    await vi.waitFor(() => expect(native.capture).toHaveBeenCalled());
    room.close();
    capture(stream);
    await admitting;
    await vi.waitFor(() => expect(stream.release).toHaveBeenCalledOnce());
    expect(track.stop).toHaveBeenCalledOnce();
    expect(stream.release).toHaveBeenCalledOnce();
    expect(sockets[0].readyState).toBe(3);
  });

  it('refreshes a nearly expired session before sending the handshake', async () => {
    authenticate(new Date(Date.now() + 1000).toISOString());
    const { room, refresh } = createRoom();
    await room.join();
    expect(refresh).toHaveBeenCalledOnce();
    expect(sockets[0].options).toEqual({
      headers: { Authorization: 'Bearer memory-access' },
    });
  });

  it('does not open a socket when refresh completes after leaving', async () => {
    authenticate('2000-01-01T00:00:00Z');
    const { room, refresh } = createRoom();
    let finish!: () => void;
    refresh.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          finish = resolve;
        }),
    );
    const joining = room.join();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    room.close();
    finish();
    await joining;
    expect(sockets).toHaveLength(0);
    expect(track.stop).not.toHaveBeenCalled();
  });

  it('offers once on eventual rosters and translates queued ICE after the answer', async () => {
    const { room } = createRoom();
    await room.join();
    const socket = await admit();
    await roster(socket, [alice]);
    expect(peers).toHaveLength(0);
    await roster(socket);
    await roster(socket);
    expect(peers).toHaveLength(1);
    expect(peers[0].config).toEqual({ iceServers: [] });
    expect(peers[0].createOffer).toHaveBeenCalledOnce();
    expect(peers[0].addTrack).toHaveBeenCalledWith(track, stream);
    expect(peers[0].addTransceiver.mock.calls).toEqual([
      ['video', { direction: 'sendrecv' }],
      ['video', { direction: 'sendrecv' }],
    ]);
    await signal(socket, {
      type: 'ice',
      candidate: 'candidate:one',
      sdp_mid: '0',
      sdp_mline_index: 0,
    });
    expect(peers[0].addIceCandidate).not.toHaveBeenCalled();
    await signal(socket, { type: 'answer', sdp: 'remote-answer' }, alice, bob, bob);
    expect(peers[0].addIceCandidate).toHaveBeenCalledWith({
      candidate: 'candidate:one',
      sdpMid: '0',
      sdpMLineIndex: 0,
    });
    peers[0].onicecandidate?.({
      candidate: { candidate: 'candidate:local', sdpMid: '0', sdpMLineIndex: 0 },
    });
    expect(socket.sent.at(-1)?.signal).toEqual({
      type: 'ice',
      candidate: 'candidate:local',
      sdp_mid: '0',
      sdp_mline_index: 0,
    });
  });

  it('answers the lower participant and ignores duplicate and stale signals', async () => {
    const { room } = createRoom();
    await room.join();
    const socket = await admit(bob);
    await roster(socket);
    expect(peers[0].createOffer).not.toHaveBeenCalled();
    await signal(socket, { type: 'offer', sdp: 'remote-offer' }, bob, alice);
    await signal(socket, { type: 'offer', sdp: 'remote-offer' }, bob, alice);
    expect(peers[0].createAnswer).toHaveBeenCalledOnce();
    expect(socket.sent.at(-1)?.signal).toEqual({ type: 'answer', sdp: 'answer-sdp' });
    await signal(socket, { type: 'ice', candidate: '' }, bob, alice, bob);
    await signal(socket, { type: 'offer', sdp: 'old-offer' }, alice, alice, server);
    expect(peers[0].createAnswer).toHaveBeenCalledOnce();
  });

  it('removes only a departed peer and keeps remaining admission', async () => {
    const { room, states } = createRoom();
    await room.join();
    const socket = await admit();
    await roster(socket);
    socket.receive({ type: 'error', request_id: bob, code: 'voice_peer_unavailable' });
    await settle();
    expect(states.at(-1)?.status).toBe('joined');
    await roster(socket, [alice]);
    expect(peers[0].close).toHaveBeenCalledOnce();
    expect(track.stop).not.toHaveBeenCalled();
  });

  it.each(['close', 'revocation', 'peer failure'])(
    'stops microphone and every peer on %s',
    async cause => {
      const { room, states } = createRoom();
      await room.join();
      const socket = await admit();
      await roster(socket);
      if (cause === 'close') socket.close();
      else if (cause === 'revocation')
        socket.receive({
          type: 'voice_left',
          participant_id: alice,
          reason: 'access_revoked',
        });
      else {
        peers[0].connectionState = 'failed';
        peers[0].onconnectionstatechange?.();
      }
      await settle();
      expect(states.at(-1)?.status).toBe('error');
      expect(track.stop).toHaveBeenCalledOnce();
      expect(stream.release).toHaveBeenCalledOnce();
      expect(peers[0].close).toHaveBeenCalledOnce();
      room.close();
      expect(track.stop).toHaveBeenCalledOnce();
    },
  );

  it('cleans capture on denied admission and room timeout', async () => {
    vi.useFakeTimers();
    const { room, states } = createRoom();
    await room.join();
    sockets[0].receive({ type: 'error', request_id: null, code: 'voice_forbidden' });
    await settle();
    expect(states.at(-1)?.error).toContain('permiso');
    const second = createRoom();
    await second.room.join();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(second.states.at(-1)?.error).toContain('no respondió');
    expect(native.capture).not.toHaveBeenCalled();
  });
});

describe('Android explicit departure', () => {
  it('releases native media before sending leave, preserves login and permits a new attempt', async () => {
    const { room, states } = createRoom();
    const session = getActiveSession();
    await room.join();
    const socket = await admit();
    await roster(socket);
    const send = vi.spyOn(socket, 'send');
    room.leave();
    room.leave();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(stream.release).toHaveBeenCalledOnce();
    expect(peers[0].close).toHaveBeenCalledOnce();
    expect(track.stop.mock.invocationCallOrder[0]).toBeLessThan(
      send.mock.invocationCallOrder[0],
    );
    expect(socket.sent.filter(command => command.type === 'voice_leave')).toHaveLength(1);
    expect(socket.readyState).toBe(3);
    expect(states.at(-1)).toMatchObject({
      status: 'left',
      participants: [],
      connectedPeers: 0,
    });
    expect(getActiveSession()).toBe(session);
    const next = createRoom();
    await next.room.join();
    await admit();
    expect(next.states.at(-1)?.status).toBe('joined');
  });
});

it('completes native departure even when sending leave fails', async () => {
  const { room, states } = createRoom();
  await room.join();
  const socket = await admit();
  vi.spyOn(socket, 'send').mockImplementation(() => {
    throw new Error('Transport closed');
  });
  expect(() => room.leave()).not.toThrow();
  expect(track.stop).toHaveBeenCalledOnce();
  expect(stream.release).toHaveBeenCalledOnce();
  expect(socket.readyState).toBe(3);
  expect(states.at(-1)?.status).toBe('left');
});

it('changes only outgoing audio and confirms microphone commands on Android', async () => {
  const { room, states } = createRoom();
  const session = getActiveSession();
  await room.join();
  const socket = await admit();
  await roster(socket);
  room.setMuted(true);
  expect(track.enabled).toBe(false);
  room.setMuted(false);
  const command = socket.sent.filter(c => c.type === 'voice_set_microphone');
  expect(command).toHaveLength(1);
  expect(command[0]).toMatchObject({ participant_id: alice, muted: true });
  expect(states.at(-1)?.microphone.announcement).toBe('pending');
  socket.receive({
    type: 'voice_microphone_set',
    request_id: command[0].request_id,
    channel_id: channel,
    participant: { participant_id: alice, user_id: alice, muted: true },
  });
  await settle();
  expect(states.at(-1)?.microphone.announcement).toBe('confirmed');
  expect(peers[0].close).not.toHaveBeenCalled();
  expect(track.stop).not.toHaveBeenCalled();
  expect(stream.release).not.toHaveBeenCalled();
  expect(getActiveSession()).toBe(session);
  room.setMuted(false);
  expect(track.enabled).toBe(true);
  socket.receive({
    type: 'voice_microphone_set',
    request_id: socket.sent.at(-1)!.request_id,
    channel_id: channel,
    participant: { participant_id: alice, user_id: alice, muted: false },
  });
  await settle();
  expect(states.at(-1)?.microphone.announcement).toBe('confirmed');
  room.leave();
});

it('keeps silence after ACK timeout and ignores that ACK after leaving', async () => {
  vi.useFakeTimers();
  const { room, states } = createRoom();
  await room.join();
  const socket = await admit();
  room.setMuted(true);
  const command = socket.sent.at(-1)!;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(states.at(-1)?.status).toBe('joined');
  expect(states.at(-1)?.microphone.announcement).toBe('error');
  expect(track.enabled).toBe(false);
  room.leave();
  socket.receive({
    type: 'voice_microphone_set',
    request_id: command.request_id,
    channel_id: channel,
    participant: { participant_id: alice, user_id: alice, muted: true },
  });
  await settle();
  expect(states.at(-1)?.status).toBe('left');
  expect(stream.release).toHaveBeenCalledOnce();
});

it('starts a fresh native participation muted and refuses ended capture', async () => {
  const states: MobileVoiceSnapshot[] = [];
  const room = new MobileVoiceRoom({
    serverId: server,
    channelId: channel,
    apiBaseUrl: 'https://gateway.example.test',
    refreshSession: vi.fn(),
    initialMuted: true,
    onChange: state => states.push(state),
  });
  rooms.push(room);
  await room.join();
  const socket = await admit();
  expect(track.enabled).toBe(false);
  expect(socket.sent[0]).toMatchObject({ type: 'voice_join', muted: true });
  track.readyState = 'ended';
  room.setMuted(false);
  expect(socket.sent.some(c => c.type === 'voice_set_microphone')).toBe(false);
  expect(states.at(-1)?.microphone.trackAvailable).toBe(false);
  expect(track.enabled).toBe(false);
});

it('immediately remutes the native track while an unmute ACK is pending', async () => {
  const { room } = createRoom();
  await room.join();
  const socket = await admit();
  const ack = (command: Record<string, unknown>) =>
    socket.receive({
      type: 'voice_microphone_set',
      request_id: command.request_id,
      channel_id: channel,
      participant: { participant_id: alice, user_id: alice, muted: command.muted },
    });
  room.setMuted(true);
  ack(socket.sent.at(-1)!);
  await settle();
  room.setMuted(false);
  const unmute = socket.sent.at(-1)!;
  expect(track.enabled).toBe(true);
  room.setMuted(true);
  expect(track.enabled).toBe(false);
  expect(socket.sent.at(-1)).toBe(unmute);
  ack(unmute);
  await settle();
  expect(socket.sent.at(-1)?.muted).toBe(true);
  expect(track.enabled).toBe(false);
  ack(socket.sent.at(-1)!);
  await settle();
  room.close();
});

it('locally silences one native receiver without signaling, and resets on departure', async () => {
  const { room, states } = createRoom();
  await room.join();
  const socket = await admit();
  const third = '123e4567-e89b-42d3-a456-426614174004';
  await roster(socket, [alice, bob, third]);
  const before = socket.sent.length;
  const selected = { kind: 'audio', enabled: true };
  const other = { kind: 'audio', enabled: true };
  room.setParticipantMuted(bob, true);
  peers[0].receivers.push({ track: selected });
  peers[0].ontrack?.({ track: selected });
  peers[1].receivers.push({ track: other });
  peers[1].ontrack?.({ track: other });
  expect(selected.enabled).toBe(false);
  expect(other.enabled).toBe(true);
  expect(track.enabled).toBe(true);
  expect(socket.sent).toHaveLength(before);
  expect(peers[0].close).not.toHaveBeenCalled();
  room.setParticipantMuted(alice, true);
  room.setParticipantMuted('unknown', true);
  expect([...states.at(-1)!.locallyMutedParticipants]).toEqual([bob]);
  room.setParticipantMuted(bob, false);
  expect(selected.enabled).toBe(true);
  room.setParticipantMuted(bob, true);
  await roster(socket, [alice, third]);
  expect(states.at(-1)!.locallyMutedParticipants.size).toBe(0);
  await roster(socket, [alice, bob, third]);
  const replacement = { kind: 'audio', enabled: true };
  peers[2].receivers.push({ track: replacement });
  peers[2].ontrack?.({ track: replacement });
  expect(replacement.enabled).toBe(true);
  // A departed peer's late event must not change a replacement's audio.
  peers[0].ontrack?.({ track: replacement });
  expect(replacement.enabled).toBe(true);
  room.setParticipantMuted(bob, true);
  room.leave();
  expect(states.at(-1)!.locallyMutedParticipants.size).toBe(0);
  expect(getActiveSession()).toBeDefined();
  room.setParticipantMuted(bob, true);
  expect(states.at(-1)!.locallyMutedParticipants.size).toBe(0);
});

it('listens without recording permission and keeps signaling while speak is denied', async () => {
  const { room, states } = createRoom();
  await room.join();
  const socket = await admit(alice, false);
  await roster(socket);
  expect(states.at(-1)?.status).toBe('joined');
  expect(native.permission).not.toHaveBeenCalled();
  expect(native.capture).not.toHaveBeenCalled();
  expect(peers[0].addTransceiver).toHaveBeenCalledWith('audio', {
    direction: 'sendrecv',
  });
  room.setMuted(false);
  expect(native.capture).not.toHaveBeenCalled();
  expect(socket.sent.some(command => command.type === 'voice_signal')).toBe(true);
  room.leave();
});

it('ignores a failed native capture after speech capability is withdrawn', async () => {
  let reject!: (reason: Error) => void;
  native.capture.mockReturnValueOnce(
    new Promise((_, fail) => {
      reject = fail;
    }),
  );
  const { room, states } = createRoom();
  await room.join();
  const admitting = admit();
  await vi.waitFor(() => expect(native.capture).toHaveBeenCalledOnce());
  const socket = sockets[0];
  socket.receive({
    type: 'voice_participants',
    server_id: server,
    channel_id: channel,
    participants: [
      { participant_id: alice, user_id: alice, muted: true, can_speak: false },
    ],
  });
  reject(new Error('retired capture'));
  await admitting;
  await vi.waitFor(() => expect(states.at(-1)?.status).toBe('joined'));
  expect(socket.readyState).toBe(1);
  expect(states.at(-1)?.microphone.canSpeak).toBe(false);
  room.leave();
});

it('binds the local meter to native senders and retires it on mute, permission loss and session socket closure', async () => {
  vi.useFakeTimers();
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
  const { room, states } = createRoom();
  await room.join();
  const socket = await admit();
  await roster(socket);
  const sender = peers[0].sender;
  sender.getStats.mockImplementation(
    async () =>
      new Map([
        [
          'audio',
          {
            id: 'microphone',
            type: 'media-source',
            kind: 'audio',
            trackIdentifier: track.id,
            timestamp: performance.now(),
            audioLevel: 0.3,
          },
        ],
      ]),
  );
  await vi.advanceTimersByTimeAsync(200);
  expect(states.at(-1)?.speakingParticipants.has(alice)).toBe(true);
  room.setMuted(true);
  expect(states.at(-1)?.speakingParticipants.size).toBe(0);
  socket.receive({
    type: 'voice_participants',
    server_id: server,
    channel_id: channel,
    participants: [
      { participant_id: alice, user_id: alice, muted: true, can_speak: false },
      { participant_id: bob, user_id: alice },
    ],
  });
  await settle();
  await vi.advanceTimersByTimeAsync(200);
  expect(states.at(-1)?.speakingParticipants.size).toBe(0);
  socket.close();
  expect(states.at(-1)?.speakingParticipants.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  vi.restoreAllMocks();
});

it('measures a received track independently of another participant from the same account and stops reading after departure', async () => {
  vi.useFakeTimers();
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
  const { room, states } = createRoom();
  await room.join();
  const socket = await admit();
  await roster(socket);
  const remote = {
    track: { id: 'remote-audio', kind: 'audio', enabled: true, readyState: 'live' },
    getStats: vi.fn(
      async () =>
        new Map([
          [
            'audio',
            {
              id: 'received',
              type: 'inbound-rtp',
              kind: 'audio',
              trackIdentifier: 'remote-audio',
              timestamp: performance.now(),
              audioLevel: 0.2,
            },
          ],
        ]),
    ),
  };
  peers[0].receivers.push(remote);
  peers[0].ontrack?.({ track: remote.track });
  await vi.advanceTimersByTimeAsync(200);
  expect(states.at(-1)?.speakingParticipants).toEqual(new Set([bob]));
  room.setParticipantMuted(bob, true);
  expect(states.at(-1)?.speakingParticipants.size).toBe(0);
  await vi.advanceTimersByTimeAsync(200);
  expect(remote.getStats).toHaveBeenCalledTimes(1);
  room.setParticipantMuted(bob, false);
  await vi.advanceTimersByTimeAsync(200);
  expect(states.at(-1)?.speakingParticipants.has(bob)).toBe(true);
  await roster(socket, [alice]);
  const count = remote.getStats.mock.calls.length;
  await vi.advanceTimersByTimeAsync(400);
  expect(states.at(-1)?.speakingParticipants.size).toBe(0);
  expect(remote.getStats).toHaveBeenCalledTimes(count);
  room.close();
  expect(vi.getTimerCount()).toBe(0);
  vi.restoreAllMocks();
});

function screenSupport() {
  const callbacks = new Map<string, () => void>();
  const visibility = {
    isVisible: vi.fn(() => true),
    startScreenAudio: vi.fn(async () => {}),
    stopScreenAudio: vi.fn(),
    addListener: vi.fn((event: string, callback: () => void) => {
      callbacks.set(event, callback);
      return { remove: vi.fn() };
    }),
  };
  native.visibility.mockResolvedValue(visibility);
  const screenTrack = Object.assign(new EventTarget(), {
    kind: 'video',
    readyState: 'live',
    stop: vi.fn(),
  });
  const screen = {
    getTracks: () => [screenTrack],
    getVideoTracks: () => [screenTrack],
    release: vi.fn(),
    toURL: () => 'screen-preview',
  };
  native.display.mockResolvedValue(screen);
  return { visibility, callbacks, screen, screenTrack };
}

it('keeps microphone and sharing when hidden, stops camera, and ends the hidden call on system stop', async () => {
  const support = screenSupport();
  const { room, states } = createRoom();
  room.setScreen(true);
  expect(native.display).not.toHaveBeenCalled();
  await room.join();
  await admit();
  const cameraTrack = Object.assign(new EventTarget(), {
    kind: 'video',
    readyState: 'live',
    stop: vi.fn(),
  });
  native.capture.mockResolvedValueOnce({
    getTracks: () => [cameraTrack],
    getVideoTracks: () => [cameraTrack],
    release: vi.fn(),
    toURL: () => 'camera-preview',
  });
  room.setCamera(true);
  room.setScreen(true);
  await settle();
  expect(states.at(-1)?.video.screen.status).toBe('on');
  support.visibility.isVisible.mockReturnValue(false);
  support.callbacks.get('background')!();
  expect(room.keepsScreenCallAlive()).toBe(true);
  expect(track.stop).not.toHaveBeenCalled();
  expect(cameraTrack.stop).toHaveBeenCalledOnce();
  expect(states.at(-1)?.status).toBe('joined');
  support.screenTrack.dispatchEvent(new Event('ended'));
  await settle();
  expect(track.stop).toHaveBeenCalledOnce();
  expect(room.keepsScreenCallAlive()).toBe(false);
  expect(support.visibility.stopScreenAudio).toHaveBeenCalled();
});

it.each(['locked', 'destroyed'])(
  'releases screen and microphone on native %s',
  async event => {
    const support = screenSupport();
    const { room } = createRoom();
    await room.join();
    await admit();
    room.setScreen(true);
    await settle();
    support.callbacks.get(event)!();
    expect(support.screenTrack.stop).toHaveBeenCalledOnce();
    expect(support.screen.release).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(room.keepsScreenCallAlive()).toBe(false);
  },
);

it('allows a listener to present without microphone permission and leaves audio connected on visible stop', async () => {
  const support = screenSupport();
  const { room, states } = createRoom();
  await room.join();
  await admit(alice, false);
  room.setScreen(true);
  await settle();
  expect(support.visibility.startScreenAudio).toHaveBeenCalledWith(
    expect.any(String),
    false,
  );
  expect(native.permission).not.toHaveBeenCalled();
  room.setScreen(false);
  await settle();
  expect(states.at(-1)?.status).toBe('joined');
  expect(support.screen.release).toHaveBeenCalledOnce();
});

it('does not keep a call alive for a pending screen picker and releases its late result', async () => {
  const support = screenSupport();
  let finish!: (value: typeof support.screen) => void;
  native.display.mockReturnValue(
    new Promise(resolve => {
      finish = resolve;
    }),
  );
  const { room } = createRoom();
  await room.join();
  await admit();
  room.setScreen(true);
  await settle();
  support.visibility.isVisible.mockReturnValue(false);
  support.callbacks.get('background')!();
  finish(support.screen);
  await settle();
  expect(support.screenTrack.stop).toHaveBeenCalledOnce();
  expect(track.stop).toHaveBeenCalledOnce();
  expect(room.keepsScreenCallAlive()).toBe(false);
});

it('keeps microphone foreground permission when sharing starts during acquisition', async () => {
  const support = screenSupport();
  const { room, states } = createRoom();
  await room.join();
  const socket = await admit(alice, false);
  await roster(socket, [alice]);
  let finishMicrophone!: (value: typeof stream) => void;
  native.capture.mockReturnValueOnce(
    new Promise(resolve => {
      finishMicrophone = resolve;
    }),
  );
  room.setMuted(false);
  await settle();
  expect(native.capture).toHaveBeenCalledOnce();
  room.setScreen(true);
  await settle();
  expect(states.at(-1)?.video.screen.status).toBe('on');
  finishMicrophone(stream);
  await settle();
  expect(states.at(-1)?.microphone.trackAvailable).toBe(true);
  expect(support.visibility.startScreenAudio).toHaveBeenLastCalledWith(
    expect.any(String),
    true,
  );
});
