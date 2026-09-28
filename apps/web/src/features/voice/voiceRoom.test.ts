import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '@discordia/shared';
import { WebVoiceRoom, type VoiceRoomSnapshot } from './voiceRoom';

const server = '123e4567-e89b-42d3-a456-426614174000';
const channel = '123e4567-e89b-42d3-a456-426614174001';
const alice = '123e4567-e89b-42d3-a456-426614174002';
const bob = '123e4567-e89b-42d3-a456-426614174003';
const sockets: FakeSocket[] = [];
const connections: FakePeer[] = [];
const stopTrack = vi.fn();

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

class FakePeer {
  connectionState = 'new';
  signalingState = 'stable';
  remoteDescription: RTCSessionDescriptionInit | null = null;
  onicecandidate: ((event: RTCPeerConnectionIceEvent) => void) | null = null;
  ontrack: ((event: RTCTrackEvent) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  addTrack = vi.fn();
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

function joined(socket: FakeSocket, self = alice) {
  socket.receive({ type: 'connected' });
  return vi.waitFor(() => {
    const request = socket.sent.find((item) => item.type === 'voice_join');
    expect(request).toBeDefined();
    socket.receive({
      type: 'voice_joined',
      request_id: request!.request_id,
      server_id: server,
      channel_id: channel,
      participant: { participant_id: self, user_id: server },
    });
  });
}

beforeEach(() => {
  sockets.length = 0;
  connections.length = 0;
  stopTrack.mockClear();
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
        getTracks: () => [{ stop: stopTrack }],
        getAudioTracks: () => [{ stop: stopTrack }],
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
    const remote = {} as MediaStream;
    connections[0].ontrack?.({ streams: [remote] } as unknown as RTCTrackEvent);
    await vi.waitFor(() => expect(states.at(-1)?.remoteStreams.size).toBe(1));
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

  it('shows a microphone permission error without opening a socket', async () => {
    vi.spyOn(navigator.mediaDevices, 'getUserMedia').mockRejectedValue(
      new DOMException('denied', 'NotAllowedError'),
    );
    const states: VoiceRoomSnapshot[] = [];
    const { room } = createRoom((state) => {
      states.push(state);
    });
    await room.join();
    expect(states.at(-1)?.status).toBe('error');
    expect(states.at(-1)?.error).toContain('micrófono');
    expect(sockets).toHaveLength(0);
  });
});
