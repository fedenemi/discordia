import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import type { VoiceSignal } from './voiceProtocol';
import { VoiceRoomSession, voiceRoomNotice } from './voiceRoomSession';

const SERVER = '10000000-0000-4000-8000-000000000001';
const CHANNEL = '20000000-0000-4000-8000-000000000001';
const OTHER_CHANNEL = '20000000-0000-4000-8000-000000000002';
const USER = '30000000-0000-4000-8000-000000000001';
// Our participant id sorts between the two peers, so we offer to HIGH only.
const LOW = '40000000-0000-4000-8000-000000000001';
const OWN = '40000000-0000-4000-8000-000000000005';
const HIGH = '40000000-0000-4000-8000-000000000009';

class FakeSocket {
  readyState = 1;
  sent: Record<string, unknown>[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn(() => {
    this.readyState = 3;
  });
  send(raw: string) {
    this.sent.push(JSON.parse(raw));
  }
  emit(event: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
  last(type: string) {
    return this.sent.filter((command) => command.type === type).at(-1);
  }
}

function fakePeer() {
  const peer = {
    remoteDescription: null as unknown,
    signalingState: 'stable',
    createOffer: vi.fn(async () => ({ sdp: 'offer-sdp' })),
    createAnswer: vi.fn(async () => ({ sdp: 'answer-sdp' })),
    setLocalDescription: vi.fn(async () => undefined),
    setRemoteDescription: vi.fn(async (value: unknown) => {
      peer.remoteDescription = value;
    }),
    addIceCandidate: vi.fn(async () => undefined),
  };
  return { peer, close: vi.fn() };
}

function fakeMedia() {
  const track = { enabled: true, readyState: 'live' };
  const peers = new Map<string, ReturnType<typeof fakePeer>>();
  return {
    track,
    peers,
    tracks: () => [track],
    createPeer: vi.fn((id: string) => {
      const device = fakePeer();
      peers.set(id, device);
      return device;
    }),
    setDeafened: vi.fn(),
    close: vi.fn(),
  };
}

const settle = async () => {
  for (let turn = 0; turn < 8; turn++) await Promise.resolve();
};

function setup(capture = true) {
  const sockets: FakeSocket[] = [];
  const media = fakeMedia();
  let next = 0;
  const session = new VoiceRoomSession({
    base: 'https://gateway.example.test',
    open: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
    media: async () => {
      if (!capture) throw new Error('denied');
      return media;
    },
    createId: () =>
      `50000000-0000-4000-8000-${String(++next).padStart(12, '0')}`,
  });
  return { session, sockets, media };
}

function participant(id: string, extra: Record<string, unknown> = {}) {
  return { participant_id: id, user_id: USER, muted: false, ...extra };
}

async function join(context: ReturnType<typeof setup>, channel = CHANNEL) {
  context.session.join(SERVER, channel);
  const socket = context.sockets.at(-1)!;
  socket.emit({ type: 'connected' });
  await settle();
  const request = socket.last('voice_join')!;
  socket.emit({
    type: 'voice_joined',
    request_id: request.request_id,
    server_id: SERVER,
    channel_id: channel,
    participant: participant(OWN, { can_speak: true }),
  });
  return socket;
}

function roster(socket: FakeSocket, ids: string[], channel = CHANNEL) {
  socket.emit({
    type: 'voice_participants',
    server_id: SERVER,
    channel_id: channel,
    participants: ids.map((id) => participant(id)),
  });
}

function signal(socket: FakeSocket, from: string, value: VoiceSignal, id = 1) {
  socket.emit({
    type: 'voice_signal',
    request_id: `60000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    channel_id: CHANNEL,
    participant_id: from,
    target_id: OWN,
    signal: value,
  });
}

beforeEach(() =>
  setActiveSession({
    accessToken: 'a.b.c',
    tokenType: 'Bearer',
    accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
    sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    identity: { userId: USER, sessionId: 'session-1', isStaff: false },
  }),
);
afterEach(() => clearActiveSession());

describe('VoiceRoomSession', () => {
  it('captures, joins and reports admission', async () => {
    const context = setup();
    const socket = await join(context);
    expect(socket.last('voice_join')).toMatchObject({
      server_id: SERVER,
      channel_id: CHANNEL,
      muted: false,
      supports_listen_only: true,
    });
    expect(context.session.getSnapshot()).toMatchObject({
      status: 'joined',
      participantId: OWN,
      microphone: { muted: false, trackAvailable: true },
    });
  });

  it('joins as a muted listener when capture is refused', async () => {
    const context = setup(false);
    const socket = await join(context);
    expect(socket.last('voice_join')).toMatchObject({ muted: true });
    roster(socket, [OWN, HIGH]);
    await settle();
    // Without media there is nothing to connect; the roster still shows.
    expect(context.media.createPeer).not.toHaveBeenCalled();
    expect(context.session.getSnapshot().participants).toHaveLength(2);
  });

  it('offers only to participants with a larger id', async () => {
    const context = setup();
    const socket = await join(context);
    roster(socket, [LOW, OWN, HIGH]);
    await settle();
    expect(context.media.peers.get(HIGH)!.peer.createOffer).toHaveBeenCalled();
    expect(
      context.media.peers.get(LOW)!.peer.createOffer,
    ).not.toHaveBeenCalled();
    expect(socket.last('voice_signal')).toMatchObject({
      participant_id: OWN,
      target_id: HIGH,
      signal: { type: 'offer', sdp: 'offer-sdp' },
    });
  });

  it('answers an offer and applies queued candidates in order', async () => {
    const context = setup();
    const socket = await join(context);
    const ice: VoiceSignal = { type: 'ice', candidate: 'c1', sdp_mid: '0' };
    signal(socket, LOW, ice, 1);
    signal(socket, LOW, { type: 'offer', sdp: 'remote' }, 2);
    // A duplicated delivery of the same request is applied once.
    signal(socket, LOW, { type: 'offer', sdp: 'remote' }, 2);
    await settle();
    const { peer } = context.media.peers.get(LOW)!;
    expect(peer.setRemoteDescription).toHaveBeenCalledTimes(1);
    expect(peer.addIceCandidate).toHaveBeenCalledWith({
      candidate: 'c1',
      sdpMid: '0',
      sdpMLineIndex: null,
    });
    expect(socket.last('voice_signal')).toMatchObject({
      target_id: LOW,
      signal: { type: 'answer', sdp: 'answer-sdp' },
    });
  });

  it('closes the connection of a participant who left', async () => {
    const context = setup();
    const socket = await join(context);
    roster(socket, [OWN, HIGH]);
    await settle();
    roster(socket, [OWN]);
    expect(context.media.peers.get(HIGH)!.close).toHaveBeenCalled();
    expect(context.session.getSnapshot().participants).toHaveLength(1);
  });

  it('ignores rosters and signals for another room', async () => {
    const context = setup();
    const socket = await join(context);
    roster(socket, [OWN, HIGH], OTHER_CHANNEL);
    roster(socket, [HIGH]);
    await settle();
    expect(context.media.createPeer).not.toHaveBeenCalled();
  });

  it('announces mute and deafen through the shared microphone rules', async () => {
    const context = setup();
    const socket = await join(context);
    context.session.setMuted(true);
    expect(context.media.track.enabled).toBe(false);
    expect(socket.last('voice_set_microphone')).toMatchObject({
      participant_id: OWN,
      muted: true,
    });
    context.session.setDeafened(true);
    expect(context.media.setDeafened).toHaveBeenLastCalledWith(true);
  });

  it('releases everything when the server removes the participant', async () => {
    const context = setup();
    const socket = await join(context);
    roster(socket, [OWN, HIGH]);
    await settle();
    socket.emit({
      type: 'voice_left',
      participant_id: OWN,
      reason: 'access_revoked',
    });
    expect(context.media.close).toHaveBeenCalled();
    expect(context.media.peers.get(HIGH)!.close).toHaveBeenCalled();
    expect(socket.close).toHaveBeenCalled();
    expect(context.session.getSnapshot()).toMatchObject({
      status: 'idle',
      notice: voiceRoomNotice('access_revoked'),
    });
  });

  it('tells the server when the user leaves, with no notice', async () => {
    const context = setup();
    const socket = await join(context);
    context.session.leave();
    expect(socket.last('voice_leave')).toMatchObject({ participant_id: OWN });
    expect(context.session.getSnapshot()).toMatchObject({
      status: 'idle',
      notice: null,
    });
  });

  it('explains a refused join and a dropped socket', async () => {
    const context = setup();
    context.session.join(SERVER, CHANNEL);
    const socket = context.sockets[0];
    socket.emit({ type: 'connected' });
    await settle();
    socket.emit({
      type: 'error',
      request_id: socket.last('voice_join')!.request_id,
      code: 'voice_forbidden',
    });
    expect(context.session.getSnapshot().notice).toBe(
      voiceRoomNotice('voice_forbidden'),
    );

    const second = await join(context);
    second.onclose?.();
    expect(context.session.getSnapshot().notice).toBe(
      voiceRoomNotice('disconnected'),
    );
  });

  it('ends a join the server could not parse', async () => {
    const context = setup();
    context.session.join(SERVER, CHANNEL);
    const socket = context.sockets[0];
    socket.emit({ type: 'connected' });
    await settle();
    expect(socket.last('voice_join')).not.toHaveProperty('deafened');
    socket.emit({
      type: 'error',
      request_id: null,
      code: 'invalid_voice_command',
    });
    expect(context.session.getSnapshot()).toMatchObject({
      status: 'idle',
      notice: voiceRoomNotice('invalid_voice_command'),
    });
  });

  it('leaves the current room before joining another', async () => {
    const context = setup();
    const first = await join(context);
    await join(context, OTHER_CHANNEL);
    expect(first.last('voice_leave')).toBeDefined();
    expect(first.close).toHaveBeenCalled();
    expect(context.session.getSnapshot()).toMatchObject({
      status: 'joined',
      channelId: OTHER_CHANNEL,
    });
  });

  it('drops a capture that finishes after the room ended', async () => {
    const context = setup();
    context.session.join(SERVER, CHANNEL);
    context.sockets[0].emit({ type: 'connected' });
    context.session.leave();
    await settle();
    expect(context.media.close).toHaveBeenCalled();
    expect(context.sockets[0].last('voice_join')).toBeUndefined();
  });
});
