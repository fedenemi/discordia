import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  getActiveSession,
  setActiveSession,
} from '@discordia/shared';
import { WebVoiceRoom, type VoiceRoomSnapshot } from './voiceRoom';
import { VoiceActivity } from './VoiceActivity';

const server = '123e4567-e89b-42d3-a456-426614174000';
const channel = '123e4567-e89b-42d3-a456-426614174001';
const alice = '123e4567-e89b-42d3-a456-426614174002';
const bob = '123e4567-e89b-42d3-a456-426614174003';
const sockets: FakeSocket[] = [];
const connections: FakePeer[] = [];
const stopTrack = vi.fn();
const track = { enabled: true, readyState: 'live', stop: stopTrack };

class FakeSocket extends EventTarget {
  static OPEN = 1;
  readyState = 1;
  protocol = 'discordia.auth.v1';
  sent: Record<string, unknown>[] = [];
  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {
    super();
    sockets.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
  receive(data: Record<string, unknown>) {
    this.dispatchEvent(
      new MessageEvent('message', { data: JSON.stringify(data) }),
    );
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
  remoteDescription: RTCSessionDescriptionInit | null = null;
  onicecandidate: ((event: RTCPeerConnectionIceEvent) => void) | null = null;
  ontrack: ((event: RTCTrackEvent) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  addTrack = vi.fn();
  addTransceiver = vi.fn();
  createDataChannel = vi.fn(
    (label: string) => new FakeVideoStateChannel(label),
  );
  ondatachannel?: (event: { channel: FakeVideoStateChannel }) => void;
  getTransceivers = () => [];
  getSenders = () => [{ replaceTrack: vi.fn().mockResolvedValue(undefined) }];
  addIceCandidate = vi.fn().mockResolvedValue(undefined);
  close = vi.fn();
  constructor() {
    connections.push(this);
  }
  async createOffer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'offer', sdp: 'offer-sdp' };
  }
  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'answer', sdp: 'answer-sdp' };
  }
  async setLocalDescription(description: RTCSessionDescriptionInit) {
    this.signalingState =
      description.type === 'offer' ? 'have-local-offer' : 'stable';
  }
  async setRemoteDescription(description: RTCSessionDescriptionInit) {
    this.remoteDescription = description;
    this.signalingState =
      description.type === 'offer' ? 'have-remote-offer' : 'stable';
  }
}

function createRoom(onChange: (state: VoiceRoomSnapshot) => void = vi.fn()) {
  const room = new WebVoiceRoom({
    serverId: server,
    channelId: channel,
    apiBaseUrl: 'https://gateway.example.test',
    refreshSession: vi.fn(),
    onChange,
  });
  return { room, onChange };
}

async function joined(socket: FakeSocket, self = alice, canSpeak = true) {
  socket.receive({ type: 'connected' });
  await vi.waitFor(() => {
    const request = socket.sent.find((item) => item.type === 'voice_join');
    expect(request).toBeDefined();
    socket.receive({
      type: 'voice_joined',
      request_id: request!.request_id,
      server_id: server,
      channel_id: channel,
      participant: {
        participant_id: self,
        user_id: server,
        muted: canSpeak ? request!.muted : true,
        deafened: request!.deafened,
        can_speak: canSpeak,
      },
    });
  });
  for (let i = 0; i < 30; i++) await Promise.resolve();
}

beforeEach(() => {
  sockets.length = 0;
  connections.length = 0;
  stopTrack.mockClear();
  track.enabled = true;
  track.readyState = 'live';
  setActiveSession({
    accessToken: 'test.jwt.token',
    tokenType: 'Bearer',
    accessTokenExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    sessionExpiresAt: new Date(Date.now() + 600_000).toISOString(),
    identity: { userId: server, sessionId: channel, isStaff: false },
  });
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('RTCPeerConnection', FakePeer);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn().mockResolvedValue({
        getTracks: () => [track],
        getAudioTracks: () => [track],
      }),
    },
  });
});

afterEach(() => {
  clearActiveSession();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('Web voice room', () => {
  it('reserves a reliable video-state channel and keeps malformed peer state separate from audio', async () => {
    const states: VoiceRoomSnapshot[] = [];
    const { room } = createRoom((state) => states.push(state));
    await room.join();
    const socket = sockets[0];
    await joined(socket);
    socket.receive({
      type: 'voice_participants',
      server_id: server,
      channel_id: channel,
      participants: [
        { participant_id: alice, user_id: server },
        { participant_id: bob, user_id: channel },
      ],
    });
    await vi.waitFor(() => expect(connections).toHaveLength(1));
    const peer = connections[0];
    expect(peer.createDataChannel).toHaveBeenCalledWith(
      'discordia.video-state.v1',
      { ordered: true },
    );
    const data = peer.createDataChannel.mock.results[0].value;
    data.onopen?.();
    expect(data.send).toHaveBeenCalledWith('{"camera":false,"screen":false}');
    const before = socket.sent.length;
    data.onmessage?.({ data: '{"camera":true,"screen":false}' });
    data.onmessage?.({ data: 'invalid' });
    data.onclose?.();
    expect(states.at(-1)?.status).toBe('joined');
    expect(stopTrack).not.toHaveBeenCalled();
    expect(socket.sent).toHaveLength(before);
    const duplicate = new FakeVideoStateChannel('discordia.video-state.v1');
    peer.ondatachannel?.({ channel: duplicate });
    expect(duplicate.close).toHaveBeenCalledOnce();
    room.leave();
    const writes = data.send.mock.calls.length;
    data.onopen?.();
    data.onmessage?.({ data: '{"camera":true,"screen":true}' });
    expect(data.send).toHaveBeenCalledTimes(writes);
    expect(states.at(-1)?.status).toBe('left');
  });
  it('uses the browser handshake, offers once to a peer, and stops media on leave', async () => {
    const states: VoiceRoomSnapshot[] = [];
    const { room } = createRoom((state) => states.push(state));
    await room.join();
    const socket = sockets[0];
    expect(socket.url).toBe('wss://gateway.example.test/ws');
    expect(socket.protocols).toEqual([
      'discordia.auth.v1',
      'discordia.jwt.test.jwt.token',
    ]);
    await joined(socket);
    socket.receive({
      type: 'voice_participants',
      server_id: server,
      channel_id: channel,
      participants: [
        { participant_id: alice, user_id: server },
        { participant_id: bob, user_id: channel },
      ],
    });
    await vi.waitFor(() =>
      expect(socket.sent.some((item) => item.type === 'voice_signal')).toBe(
        true,
      ),
    );
    expect(
      (
        socket.sent.find((item) => item.type === 'voice_signal')!.signal as {
          type: string;
        }
      ).type,
    ).toBe('offer');
    expect(connections).toHaveLength(1);
    expect(connections[0].addTransceiver.mock.calls).toEqual([
      ['video', { direction: 'sendrecv' }],
      ['video', { direction: 'sendrecv' }],
    ]);
    const remote = {
      getAudioTracks: () => [],
      getTracks: () => [],
    } as unknown as MediaStream;
    connections[0].ontrack?.({
      streams: [remote],
      track: { kind: 'audio' },
    } as unknown as RTCTrackEvent);
    await vi.waitFor(() => expect(states.at(-1)?.remoteStreams.size).toBe(1));
    connections[0].ontrack?.({
      track: { kind: 'video' },
      streams: [{ getAudioTracks: () => [], getTracks: () => [] }],
    } as unknown as RTCTrackEvent);
    expect(states.at(-1)?.remoteStreams.get(bob)).toBe(remote);
    expect(states.at(-1)?.participants).toHaveLength(2);
    socket.receive({
      type: 'voice_participants',
      server_id: server,
      channel_id: channel,
      participants: [{ participant_id: alice, user_id: server }],
    });
    await vi.waitFor(() => expect(connections[0].close).toHaveBeenCalled());
    connections[0].connectionState = 'failed';
    connections[0].onconnectionstatechange?.();
    expect(states.at(-1)?.status).toBe('joined');
    room.close();
    expect(stopTrack).toHaveBeenCalled();
    expect(connections[0].close).toHaveBeenCalled();
    expect(states.at(-1)?.remoteStreams.size).toBe(0);
    expect(socket.sent.some((item) => item.type === 'voice_leave')).toBe(true);
  });

  it('answers a directed offer after queued ICE and rejects a denied admission', async () => {
    const states: VoiceRoomSnapshot[] = [];
    const { room } = createRoom((state) => states.push(state));
    await room.join();
    const socket = sockets[0];
    await joined(socket, bob);
    const signal = (type: string, value: Record<string, unknown>) =>
      socket.receive({
        type: 'voice_signal',
        request_id: crypto.randomUUID(),
        channel_id: channel,
        participant_id: alice,
        target_id: bob,
        signal: { type, ...value },
      });
    signal('ice', {
      candidate: 'candidate:test',
      sdp_mid: '0',
      sdp_mline_index: 0,
    });
    signal('offer', { sdp: 'offer-sdp' });
    await vi.waitFor(() =>
      expect(
        socket.sent.some(
          (item) =>
            item.type === 'voice_signal' &&
            (item.signal as { type: string }).type === 'answer',
        ),
      ).toBe(true),
    );
    expect(connections[0].addIceCandidate).toHaveBeenCalledOnce();
    room.close();

    const next = createRoom((state) => states.push(state));
    await next.room.join();
    sockets[1].receive({ type: 'connected' });
    await vi.waitFor(() =>
      expect(sockets[1].sent.some((item) => item.type === 'voice_join')).toBe(
        true,
      ),
    );
    const request = sockets[1].sent.find((item) => item.type === 'voice_join')!;
    sockets[1].receive({
      type: 'error',
      request_id: request.request_id,
      code: 'voice_forbidden',
    });
    await vi.waitFor(() => expect(states.at(-1)?.status).toBe('error'));
    expect(states.at(-1)?.error).toContain('permiso');
    expect(stopTrack).toHaveBeenCalled();
  });

  it('keeps the room open when a departing peer makes an ICE signal stale', async () => {
    const states: VoiceRoomSnapshot[] = [];
    const { room } = createRoom((state) => {
      states.push(state);
    });
    await room.join();
    const socket = sockets[0];
    await joined(socket);
    socket.receive({
      type: 'error',
      request_id: crypto.randomUUID(),
      code: 'voice_peer_unavailable',
    });
    await vi.waitFor(() => expect(states.at(-1)?.status).toBe('joined'));
    expect(socket.readyState).toBe(FakeSocket.OPEN);
    room.close();
  });

  it('explains revoked access and stops audio when the server removes this participant', async () => {
    const states: VoiceRoomSnapshot[] = [];
    const { room } = createRoom((state) => states.push(state));
    await room.join();
    const socket = sockets[0];
    await joined(socket);
    socket.receive({
      type: 'voice_left',
      participant_id: alice,
      reason: 'access_revoked',
    });
    await vi.waitFor(() => expect(states.at(-1)?.status).toBe('error'));
    expect(states.at(-1)?.error).toContain('Perdiste acceso');
    expect(stopTrack).toHaveBeenCalled();
    expect(socket.readyState).toBe(3);
  });

  it('requests the microphone only after admission and closes on capture denial', async () => {
    vi.spyOn(navigator.mediaDevices, 'getUserMedia').mockRejectedValue(
      new DOMException('denied', 'NotAllowedError'),
    );
    const states: VoiceRoomSnapshot[] = [];
    const { room } = createRoom((state) => {
      states.push(state);
    });
    await room.join();
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    await joined(sockets[0]);
    await vi.waitFor(() => expect(states.at(-1)?.status).toBe('error'));
    expect(states.at(-1)?.error).toContain('micrófono');
    expect(sockets[0].readyState).toBe(3);
  });
});

describe('Web departure races', () => {
  it('stops local and remote audio before notifying departure and leaves login intact', async () => {
    const states: VoiceRoomSnapshot[] = [];
    const { room } = createRoom((state) => states.push(state));
    const session = getActiveSession();
    await room.join();
    const socket = sockets[0];
    await joined(socket);
    socket.receive({
      type: 'voice_participants',
      server_id: server,
      channel_id: channel,
      participants: [
        { participant_id: alice, user_id: server },
        { participant_id: bob, user_id: channel },
      ],
    });
    await vi.waitFor(() => expect(connections).toHaveLength(1));
    const stopRemote = vi.fn();
    const remote = {
      getAudioTracks: () => [],
      getTracks: () => [{ stop: stopRemote }],
    } as unknown as MediaStream;
    connections[0].ontrack?.({
      streams: [remote],
      track: { kind: 'audio' },
    } as unknown as RTCTrackEvent);
    const send = vi.spyOn(socket, 'send');
    room.leave();
    room.leave();
    expect(stopTrack).toHaveBeenCalledOnce();
    expect(stopRemote).toHaveBeenCalledOnce();
    expect(connections[0].close).toHaveBeenCalledOnce();
    expect(stopTrack.mock.invocationCallOrder[0]).toBeLessThan(
      send.mock.invocationCallOrder[0],
    );
    expect(
      socket.sent.filter((command) => command.type === 'voice_leave'),
    ).toHaveLength(1);
    expect(socket.readyState).toBe(3);
    expect(states.at(-1)).toMatchObject({
      status: 'left',
      participants: [],
      connectedPeers: 0,
    });
    expect(states.at(-1)?.remoteStreams.size).toBe(0);
    expect(getActiveSession()).toBe(session);
    connections[0].ontrack?.({
      streams: [remote],
      track: { kind: 'audio' },
    } as unknown as RTCTrackEvent);
    expect(states.at(-1)?.remoteStreams.size).toBe(0);
  });

  it('cannot create another peer when a roster resumes after leaving', async () => {
    let finish!: (value: RTCSessionDescriptionInit) => void;
    vi.spyOn(FakePeer.prototype, 'createOffer').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const states: VoiceRoomSnapshot[] = [];
    const { room } = createRoom((state) => states.push(state));
    await room.join();
    const socket = sockets[0];
    await joined(socket);
    socket.receive({
      type: 'voice_participants',
      server_id: server,
      channel_id: channel,
      participants: [
        { participant_id: alice, user_id: server },
        { participant_id: bob, user_id: channel },
        {
          participant_id: '123e4567-e89b-42d3-a456-426614174004',
          user_id: channel,
        },
      ],
    });
    await vi.waitFor(() => expect(finish).toBeDefined());
    room.leave();
    finish({ type: 'offer', sdp: 'old-offer' });
    for (let i = 0; i < 12; i++) await Promise.resolve();
    expect(connections).toHaveLength(1);
    expect(socket.sent.some((command) => command.type === 'voice_signal')).toBe(
      false,
    );
    expect(states.at(-1)?.status).toBe('left');
  });

  it('releases late capture and never reuses a departed attempt', async () => {
    let finish!: (value: MediaStream) => void;
    vi.spyOn(navigator.mediaDevices, 'getUserMedia').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const states: VoiceRoomSnapshot[] = [];
    const { room } = createRoom((state) => states.push(state));
    await room.join();
    await joined(sockets[0]);
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    room.leave();
    await room.join();
    finish({ getTracks: () => [track] } as unknown as MediaStream);
    await vi.waitFor(() => expect(stopTrack).toHaveBeenCalledOnce());
    expect(sockets).toHaveLength(1);
    expect(sockets[0].readyState).toBe(3);
    expect(states.at(-1)?.status).toBe('left');
  });

  it('does not open a socket when refresh finishes after leave', async () => {
    setActiveSession({
      ...getActiveSession()!,
      accessTokenExpiresAt: new Date(Date.now() + 1000).toISOString(),
    });
    let finish!: () => void;
    const refresh = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const states: VoiceRoomSnapshot[] = [];
    const room = new WebVoiceRoom({
      apiBaseUrl: 'https://gateway.example.test',
      serverId: server,
      channelId: channel,
      refreshSession: refresh,
      onChange: (state) => states.push(state),
    });
    const joining = room.join();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    room.leave();
    finish();
    await joining;
    expect(sockets).toHaveLength(0);
    expect(states.at(-1)?.status).toBe('left');
  });

  it('does not answer or apply late SDP after departure', async () => {
    const { room } = createRoom();
    await room.join();
    const socket = sockets[0];
    await joined(socket, bob);
    let finish!: () => void;
    vi.spyOn(FakePeer.prototype, 'setRemoteDescription').mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const answer = vi.spyOn(FakePeer.prototype, 'createAnswer');
    socket.receive({
      type: 'voice_signal',
      request_id: crypto.randomUUID(),
      channel_id: channel,
      participant_id: alice,
      target_id: bob,
      signal: { type: 'offer', sdp: 'offer' },
    });
    await vi.waitFor(() => expect(finish).toBeDefined());
    room.leave();
    finish();
    for (let i = 0; i < 12; i++) await Promise.resolve();
    expect(answer).not.toHaveBeenCalled();
    expect(socket.sent.some((command) => command.type === 'voice_signal')).toBe(
      false,
    );
  });
});

it('completes local departure even when sending leave fails', async () => {
  const states: VoiceRoomSnapshot[] = [];
  const { room } = createRoom((state) => states.push(state));
  await room.join();
  await joined(sockets[0]);
  vi.spyOn(sockets[0], 'send').mockImplementation(() => {
    throw new Error('Transport closed');
  });
  expect(() => room.leave()).not.toThrow();
  expect(stopTrack).toHaveBeenCalledOnce();
  expect(sockets[0].readyState).toBe(3);
  expect(states.at(-1)?.status).toBe('left');
});

it('mutes and resumes the outgoing track without closing incoming audio or login', async () => {
  const states: VoiceRoomSnapshot[] = [];
  const { room } = createRoom((state) => states.push(state));
  const session = getActiveSession();
  await room.join();
  const socket = sockets[0];
  await joined(socket);
  socket.receive({
    type: 'voice_participants',
    server_id: server,
    channel_id: channel,
    participants: [
      { participant_id: alice, user_id: server, muted: false },
      { participant_id: bob, user_id: channel, muted: true },
    ],
  });
  await vi.waitFor(() => expect(connections).toHaveLength(1));
  const stopRemote = vi.fn();
  const remote = {
    getAudioTracks: () => [],
    getTracks: () => [{ stop: stopRemote }],
  } as unknown as MediaStream;
  connections[0].ontrack?.({
    streams: [remote],
    track: { kind: 'audio' },
  } as unknown as RTCTrackEvent);
  room.setMuted(true);
  room.setMuted(false);
  expect(track.enabled).toBe(false);
  const mute = socket.sent.filter((c) => c.type === 'voice_set_microphone');
  expect(mute).toHaveLength(1);
  expect(mute[0]).toMatchObject({ participant_id: alice, muted: true });
  expect(states.at(-1)?.microphone.announcement).toBe('pending');
  socket.receive({
    type: 'voice_microphone_set',
    request_id: mute[0].request_id,
    channel_id: channel,
    participant: { participant_id: alice, user_id: server, muted: true },
  });
  await vi.waitFor(() =>
    expect(states.at(-1)?.microphone.announcement).toBe('confirmed'),
  );
  expect(states.at(-1)?.participants[1].muted).toBe(true);
  expect(states.at(-1)?.remoteStreams.get(bob)).toBe(remote);
  expect(stopRemote).not.toHaveBeenCalled();
  expect(connections[0].close).not.toHaveBeenCalled();
  expect(stopTrack).not.toHaveBeenCalled();
  expect(getActiveSession()).toBe(session);
  room.setMuted(false);
  expect(track.enabled).toBe(true);
  const unmute = socket.sent.at(-1)!;
  socket.receive({
    type: 'voice_microphone_set',
    request_id: unmute.request_id,
    channel_id: channel,
    participant: { participant_id: alice, user_id: server, muted: false },
  });
  await vi.waitFor(() =>
    expect(states.at(-1)?.microphone.announcement).toBe('confirmed'),
  );
  room.leave();
});

it('keeps a failed announcement recoverable but stops audio on revoked access', async () => {
  const states: VoiceRoomSnapshot[] = [];
  const { room } = createRoom((state) => states.push(state));
  await room.join();
  const socket = sockets[0];
  await joined(socket);
  room.setMuted(true);
  const request = socket.sent.at(-1)!;
  socket.receive({
    type: 'error',
    request_id: request.request_id,
    code: 'invalid_voice_command',
  });
  await vi.waitFor(() =>
    expect(states.at(-1)?.microphone.announcement).toBe('error'),
  );
  expect(states.at(-1)?.status).toBe('joined');
  expect(track.enabled).toBe(false);
  expect(socket.readyState).toBe(1);
  room.setMuted(true);
  socket.receive({
    type: 'error',
    request_id: socket.sent.at(-1)!.request_id,
    code: 'voice_forbidden',
  });
  await vi.waitFor(() => expect(states.at(-1)?.status).toBe('error'));
  expect(stopTrack).toHaveBeenCalled();
});

it('applies a retained mute before joining again and refuses a missing track', async () => {
  const room = new WebVoiceRoom({
    serverId: server,
    channelId: channel,
    apiBaseUrl: 'https://gateway.example.test',
    refreshSession: vi.fn(),
    initialMuted: true,
    onChange: vi.fn(),
  });
  await room.join();
  await joined(sockets[0]);
  expect(track.enabled).toBe(false);
  expect(sockets[0].sent[0]).toMatchObject({ type: 'voice_join', muted: true });
  room.close();
  const states: VoiceRoomSnapshot[] = [];
  vi.spyOn(navigator.mediaDevices, 'getUserMedia').mockResolvedValue({
    getTracks: () => [],
    getAudioTracks: () => [],
  } as unknown as MediaStream);
  await createRoom((state) => states.push(state)).room.join();
  await joined(sockets[1]);
  expect(states.at(-1)?.status).toBe('error');
  expect(sockets).toHaveLength(2);
});

it('immediately remutes the browser track while an unmute ACK is pending', async () => {
  const { room } = createRoom();
  await room.join();
  const socket = sockets[0];
  await joined(socket);
  const ack = (command: Record<string, unknown>) =>
    socket.receive({
      type: 'voice_microphone_set',
      request_id: command.request_id,
      channel_id: channel,
      participant: {
        participant_id: alice,
        user_id: server,
        muted: command.muted,
      },
    });
  room.setMuted(true);
  ack(socket.sent.at(-1)!);
  await vi.waitFor(() => expect(socket.sent.at(-1)?.muted).toBe(true));
  for (let i = 0; i < 12; i++) await Promise.resolve();
  room.setMuted(false);
  const unmute = socket.sent.at(-1)!;
  expect(track.enabled).toBe(true);
  room.setMuted(true);
  expect(track.enabled).toBe(false);
  expect(socket.sent.at(-1)).toBe(unmute);
  ack(unmute);
  await vi.waitFor(() => expect(socket.sent.at(-1)?.muted).toBe(true));
  expect(track.enabled).toBe(false);
  ack(socket.sent.at(-1)!);
  room.close();
});

it('mutes only the selected receiver, applies late tracks and forgets departed participants', async () => {
  const states: VoiceRoomSnapshot[] = [];
  const { room } = createRoom((state) => states.push(state));
  await room.join();
  const socket = sockets[0];
  await joined(socket);
  const third = '123e4567-e89b-42d3-a456-426614174004';
  const roster = (ids: string[]) =>
    socket.receive({
      type: 'voice_participants',
      server_id: server,
      channel_id: channel,
      participants: ids.map((id) => ({ participant_id: id, user_id: channel })),
    });
  roster([alice, bob, third]);
  await vi.waitFor(() => expect(connections).toHaveLength(2));
  await vi.waitFor(() => expect(states.at(-1)?.participants).toHaveLength(3));
  const before = socket.sent.length;
  const selected = { kind: 'audio', enabled: true, stop: vi.fn() };
  const other = { kind: 'audio', enabled: true, stop: vi.fn() };
  const incoming = (peer: FakePeer, audio: typeof selected) =>
    peer.ontrack?.({
      track: audio,
      streams: [{ getAudioTracks: () => [audio], getTracks: () => [audio] }],
    } as unknown as RTCTrackEvent);
  room.setParticipantMuted(bob, true);
  incoming(connections[0], selected);
  incoming(connections[1], other);
  expect(selected.enabled).toBe(false);
  expect(other.enabled).toBe(true);
  expect(track.enabled).toBe(true);
  expect(socket.sent).toHaveLength(before);
  expect(connections[0].close).not.toHaveBeenCalled();
  room.setParticipantMuted(alice, true);
  room.setParticipantMuted('unknown', true);
  expect([...states.at(-1)!.locallyMutedParticipants]).toEqual([bob]);
  room.setParticipantMuted(bob, false);
  expect(selected.enabled).toBe(true);
  room.setParticipantMuted(bob, true);
  roster([alice, third]);
  await vi.waitFor(() =>
    expect(states.at(-1)!.locallyMutedParticipants.size).toBe(0),
  );
  // Reappearing participation starts audible; the old callback cannot mute it.
  roster([alice, bob, third]);
  await vi.waitFor(() => expect(connections).toHaveLength(3));
  const replacement = { kind: 'audio', enabled: true, stop: vi.fn() };
  incoming(connections[2], replacement);
  expect(replacement.enabled).toBe(true);
  room.setParticipantMuted(bob, true);
  room.leave();
  expect(states.at(-1)!.locallyMutedParticipants.size).toBe(0);
  expect(getActiveSession()).toBeDefined();
  room.setParticipantMuted(bob, true);
  expect(states.at(-1)!.locallyMutedParticipants.size).toBe(0);
});

it('joins listen-only without capture, receives audio and requires explicit capture after restoration', async () => {
  const analyse = vi.spyOn(VoiceActivity.prototype, 'add');
  const removeAnalysis = vi.spyOn(VoiceActivity.prototype, 'remove');
  const states: VoiceRoomSnapshot[] = [];
  const { room } = createRoom((state) => states.push(state));
  await room.join();
  const socket = sockets[0];
  await joined(socket, alice, false);
  const roster = (can_speak: boolean) =>
    socket.receive({
      type: 'voice_participants',
      server_id: server,
      channel_id: channel,
      participants: [
        { participant_id: alice, user_id: server, muted: true, can_speak },
        { participant_id: bob, user_id: channel },
      ],
    });
  roster(false);
  await vi.waitFor(() => expect(connections).toHaveLength(1));
  expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
  expect(connections[0].addTransceiver).toHaveBeenCalledWith('audio', {
    direction: 'sendrecv',
  });
  room.setMuted(false);
  expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
  const incoming = { enabled: true, stop: vi.fn() };
  const stream = {
    getAudioTracks: () => [incoming],
    getTracks: () => [incoming],
  } as unknown as MediaStream;
  connections[0].ontrack?.({
    streams: [stream],
    track: { kind: 'audio' },
  } as unknown as RTCTrackEvent);
  expect(analyse).toHaveBeenCalledWith(bob, stream);
  expect(incoming.enabled).toBe(true);
  roster(true);
  await vi.waitFor(() => expect(states.at(-1)?.microphone.canSpeak).toBe(true));
  expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
  expect(states.at(-1)?.microphone.muted).toBe(true);
  room.setMuted(false);
  await vi.waitFor(() => expect(track.enabled).toBe(true));
  await vi.waitFor(() =>
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledOnce(),
  );
  const microphone = await vi.mocked(navigator.mediaDevices.getUserMedia).mock
    .results[0].value;
  expect(analyse).toHaveBeenCalledWith(alice, microphone);
  roster(false);
  expect(removeAnalysis).toHaveBeenCalledWith(alice);
  expect(track.enabled).toBe(false);
  expect(stopTrack).toHaveBeenCalled();
  expect(incoming.enabled).toBe(true);
  room.leave();
});

it('keeps listening when capture rejects after a role permission was withdrawn', async () => {
  let reject!: (reason: Error) => void;
  vi.mocked(navigator.mediaDevices.getUserMedia).mockReturnValueOnce(
    new Promise((_, fail) => {
      reject = fail;
    }),
  );
  const states: VoiceRoomSnapshot[] = [];
  const { room } = createRoom((state) => states.push(state));
  await room.join();
  const socket = sockets[0];
  await joined(socket);
  await vi.waitFor(() =>
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledOnce(),
  );
  socket.receive({
    type: 'voice_participants',
    server_id: server,
    channel_id: channel,
    participants: [
      { participant_id: alice, user_id: server, muted: true, can_speak: false },
    ],
  });
  reject(new Error('retired capture'));
  await vi.waitFor(() => expect(states.at(-1)?.status).toBe('joined'));
  expect(states.at(-1)?.microphone.canSpeak).toBe(false);
  expect(socket.readyState).toBe(1);
  room.leave();
});

it.each(['leave', 'close', 'disconnect'] as const)(
  'owns screen capture until %s without changing microphone on screen stop',
  async (exit) => {
    class ScreenTrack extends EventTarget {
      kind = 'video';
      readyState = 'live';
      stop = vi.fn(() => {
        this.readyState = 'ended';
      });
    }
    const captured: ScreenTrack[] = [];
    const getDisplayMedia = vi.fn(async () => {
      const screen = new ScreenTrack();
      captured.push(screen);
      return { getTracks: () => [screen], getVideoTracks: () => [screen] };
    });
    Object.assign(navigator.mediaDevices, { getDisplayMedia });
    vi.stubGlobal(
      'MediaStream',
      class {
        constructor(readonly tracks: ScreenTrack[]) {}
        getVideoTracks() {
          return this.tracks;
        }
      },
    );
    const states: VoiceRoomSnapshot[] = [];
    const { room } = createRoom((state) => states.push(state));
    room.setScreen(true);
    expect(getDisplayMedia).not.toHaveBeenCalled();
    await room.join();
    await joined(sockets[0]);
    room.setScreen(true);
    await vi.waitFor(() => expect(states.at(-1)?.screen?.status).toBe('on'));
    room.setScreen(false);
    expect(captured[0].readyState).toBe('ended');
    expect(stopTrack).not.toHaveBeenCalled();
    expect(states.at(-1)?.status).toBe('joined');
    room.setScreen(true);
    await vi.waitFor(() => expect(states.at(-1)?.screen?.status).toBe('on'));
    if (exit === 'disconnect') sockets[0].close();
    else room[exit]();
    expect(captured.every((track) => track.readyState === 'ended')).toBe(true);
    expect(stopTrack).toHaveBeenCalled();
    room.setScreen(true);
    expect(getDisplayMedia).toHaveBeenCalledTimes(2);
  },
);

it('declares initial silence and applies combined changes without changing participation', async () => {
  const states: VoiceRoomSnapshot[] = [];
  const room = new WebVoiceRoom({
    serverId: server,
    channelId: channel,
    apiBaseUrl: 'https://gateway.example.test',
    initialDeafened: true,
    refreshSession: vi.fn(),
    onChange: (state) => states.push(state),
  });
  await room.join();
  await joined(sockets[0]);
  const socket = sockets[0];
  expect(socket.sent.find((c) => c.type === 'voice_join')).toMatchObject({
    muted: true,
    deafened: true,
  });
  expect(track.enabled).toBe(false);
  room.setDeafened(false);
  expect(socket.sent.at(-1)).toMatchObject({ muted: true, deafened: false });
  expect(states.at(-1)?.participantId).toBe(alice);
  room.leave();
});

it('lets a listener silence playback with no capture and fences late unmute capture', async () => {
  const states: VoiceRoomSnapshot[] = [];
  const { room } = createRoom((state) => states.push(state));
  await room.join();
  const socket = sockets[0];
  await joined(socket, alice, false);
  expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
  room.setDeafened(true);
  expect(states.at(-1)?.microphone).toMatchObject({
    deafened: true,
    muted: true,
  });
  expect(socket.sent.at(-1)).toMatchObject({ deafened: true, muted: true });
  const pending = socket.sent.at(-1)!;
  socket.receive({
    type: 'voice_microphone_set',
    request_id: pending.request_id,
    channel_id: channel,
    participant: {
      participant_id: alice,
      user_id: server,
      muted: true,
      deafened: true,
    },
  });
  await vi.waitFor(() =>
    expect(states.at(-1)?.microphone.announcement).toBe('confirmed'),
  );
  socket.receive({
    type: 'voice_participants',
    server_id: server,
    channel_id: channel,
    participants: [
      {
        participant_id: alice,
        user_id: server,
        muted: true,
        deafened: true,
        can_speak: true,
      },
    ],
  });
  await vi.waitFor(() => expect(states.at(-1)?.microphone.canSpeak).toBe(true));
  let finish!: (stream: MediaStream) => void;
  vi.mocked(navigator.mediaDevices.getUserMedia).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  room.setMuted(false);
  room.setDeafened(true);
  finish({
    getTracks: () => [track],
    getAudioTracks: () => [track],
  } as unknown as MediaStream);
  await vi.waitFor(() =>
    expect(states.at(-1)?.microphone.trackAvailable).toBe(true),
  );
  expect(track.enabled).toBe(false);
  expect(states.at(-1)?.microphone).toMatchObject({
    deafened: true,
    muted: true,
  });
  room.leave();
});
