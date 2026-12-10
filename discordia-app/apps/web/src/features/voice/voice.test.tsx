import {
  ActionToastProvider,
  clearActiveSession,
  setActiveSession,
  VoiceRoomProvider,
  type PrivateCallSession,
  type PrivateCallView,
  type ServerChannel,
  type VoiceChannelPresence,
  type VoiceRoomOptions,
} from '@discordia/shared';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createCallAudio,
  createVoiceRoomMedia,
  readVoiceLevel,
  SELF_LEVEL,
} from '../../platform/webrtc';
import { user } from '../../test/user';
import { CallView, StartCallButton } from './Calls';
import { VoiceDock, VoiceRoomPanel } from './Voice';

const SERVER = '10000000-0000-4000-8000-000000000001';
const CHANNEL = '20000000-0000-4000-8000-000000000001';
const USER = '30000000-0000-4000-8000-000000000001';
const OWN = '40000000-0000-4000-8000-000000000005';

class FakePeer {
  static last: FakePeer;
  connectionState = 'new';
  remoteDescription = null;
  signalingState = 'stable';
  onicecandidate: ((event: { candidate: unknown }) => void) | null = null;
  ontrack:
    | ((event: {
        track: { kind: string };
        streams: unknown[];
        transceiver: { mid: string | null };
      }) => void)
    | null = null;
  onconnectionstatechange: (() => void) | null = null;
  addTrack = vi.fn();
  close = vi.fn();
  constructor() {
    FakePeer.last = this;
  }
}

function fakeStream() {
  const track = { enabled: true, readyState: 'live', stop: vi.fn() };
  return {
    track,
    getTracks: () => [track],
    getAudioTracks: () => [track],
  };
}

class FakeAudio {
  static last: FakeAudio;
  srcObject: unknown = null;
  muted = false;
  play = vi.fn(async () => undefined);
  constructor() {
    FakeAudio.last = this;
  }
}

function stubMedia() {
  const stream = fakeStream();
  vi.stubGlobal('RTCPeerConnection', FakePeer);
  vi.stubGlobal('Audio', FakeAudio);
  // No Web Audio in the test: the adapter must still work without levels.
  vi.stubGlobal('AudioContext', undefined);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => stream) },
  });
  return stream;
}

function signIn() {
  act(() =>
    setActiveSession({
      accessToken: 'a.b.c',
      tokenType: 'Bearer',
      accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
      sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      identity: { userId: USER, sessionId: 'x1', isStaff: false },
    }),
  );
}

beforeEach(signIn);
afterEach(() => {
  act(() => clearActiveSession());
  vi.unstubAllGlobals();
});

describe('browser WebRTC adapter', () => {
  it('captures for a room, connects peers and honours deafen', async () => {
    const stream = stubMedia();
    const media = await createVoiceRoomMedia(new AbortController().signal);
    expect(media.tracks()).toEqual([stream.track]);
    expect(readVoiceLevel(SELF_LEVEL)).toBeUndefined();

    const ice = vi.fn();
    const failed = vi.fn();
    const device = media.createPeer('p2', { ice, failed });
    const peer = FakePeer.last;
    expect(peer.addTrack).toHaveBeenCalledWith(stream.track, stream);

    peer.onicecandidate?.({
      candidate: { candidate: 'c1', sdpMid: '0', sdpMLineIndex: 0 },
    });
    peer.onicecandidate?.({ candidate: null });
    expect(ice).toHaveBeenCalledTimes(1);
    expect(ice).toHaveBeenCalledWith({
      type: 'ice',
      candidate: 'c1',
      sdp_mid: '0',
      sdp_mline_index: 0,
    });

    peer.ontrack?.({
      track: { kind: 'audio' },
      streams: [{}],
      transceiver: { mid: '0' },
    });
    // A video track is the room video's, never a second audio element.
    const audio = FakeAudio.last;
    peer.ontrack?.({
      track: { kind: 'video' },
      streams: [],
      transceiver: { mid: '1' },
    });
    expect(FakeAudio.last).toBe(audio);
    expect(media.video?.getSnapshot()).toMatchObject({
      available: true,
      kinds: ['camera'],
    });
    media.setDeafened(true);
    expect(FakeAudio.last.muted).toBe(true);
    peer.connectionState = 'failed';
    peer.onconnectionstatechange?.();
    expect(failed).toHaveBeenCalled();

    device.close();
    expect(peer.close).toHaveBeenCalled();
    media.close();
    expect(stream.track.stop).toHaveBeenCalled();
    expect(media.video?.getSnapshot().available).toBe(false);
  });

  it('stops a capture that finishes after the room ended', async () => {
    const stream = stubMedia();
    const controller = new AbortController();
    controller.abort();
    await expect(createVoiceRoomMedia(controller.signal)).rejects.toThrow();
    expect(stream.track.stop).toHaveBeenCalled();
  });

  it('builds a call peer that reports its state and mutes', async () => {
    const stream = stubMedia();
    const events = {
      signal: new AbortController().signal,
      ice: vi.fn(),
      connected: vi.fn(),
      failed: vi.fn(),
    };
    const device = await createCallAudio(events);
    const peer = FakePeer.last;
    peer.connectionState = 'connected';
    peer.onconnectionstatechange?.();
    expect(events.connected).toHaveBeenCalled();
    device.mute(true);
    expect(stream.track.enabled).toBe(false);
    device.close();
    expect(peer.close).toHaveBeenCalled();
    expect(stream.track.stop).toHaveBeenCalled();
  });
});

class FakeSocket {
  readyState = 1;
  sent: Record<string, unknown>[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  send(raw: string) {
    this.sent.push(JSON.parse(raw));
  }
  emit(event: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
}

const channel: ServerChannel = {
  id: CHANNEL,
  name: 'sala',
  kind: 'voice',
  position: 0,
  version: 1,
};

const presence: VoiceChannelPresence = {
  status: 'ready',
  participants: [
    { participant_id: OWN, user_id: USER, muted: false, displayName: 'Ana' },
  ],
};

function mountRoom(roster: VoiceChannelPresence = presence) {
  const socket = new FakeSocket();
  let next = 0;
  const options: VoiceRoomOptions = {
    base: 'https://gateway.example.test',
    open: () => socket as unknown as WebSocket,
    media: async () => {
      throw new Error('no microphone in tests');
    },
    createId: () =>
      `50000000-0000-4000-8000-${String(++next).padStart(12, '0')}`,
  };
  render(
    <ActionToastProvider>
      <VoiceRoomProvider options={options}>
        <VoiceRoomPanel
          serverId={SERVER}
          channel={channel}
          presence={roster}
          self={{ name: 'Ana', avatarUrl: null }}
        />
        <VoiceDock label="Ajedrez" />
      </VoiceRoomProvider>
    </ActionToastProvider>,
  );
  return socket;
}

describe('voice room panel', () => {
  it('shows who is inside, joins, and offers the controls', async () => {
    const socket = mountRoom();
    expect(screen.getByText('En el canal: Ana')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Unirme al canal' }));
    expect(screen.getByText('Entrando al canal…')).toBeInTheDocument();

    await act(async () => {
      socket.emit({ type: 'connected' });
    });
    const join = socket.sent.find((command) => command.type === 'voice_join')!;
    await act(async () => {
      socket.emit({
        type: 'voice_joined',
        request_id: join.request_id,
        server_id: SERVER,
        channel_id: CHANNEL,
        participant: {
          participant_id: OWN,
          user_id: USER,
          muted: true,
          can_speak: true,
        },
      });
    });
    expect(screen.getByText('Ana (vos)')).toBeInTheDocument();
    expect(screen.getByText('Voz conectada')).toBeInTheDocument();
    expect(screen.getByText('Ajedrez')).toBeInTheDocument();

    await user.click(
      screen.getAllByRole('button', { name: 'Salir del canal de voz' })[0],
    );
    expect(socket.sent.some((command) => command.type === 'voice_leave')).toBe(
      true,
    );
    expect(
      screen.getByRole('button', { name: 'Unirme al canal' }),
    ).toBeInTheDocument();
  });
});

function fakeCall(view: Partial<PrivateCallView>) {
  const state: PrivateCallView = {
    connection: 'ready',
    call: {
      id: 'c1',
      conversation_id: 'd1',
      caller_id: 'other',
      callee_id: USER,
      caller_endpoint: 'e1',
      callee_endpoint: null,
      state: 'ringing',
      revision: 1,
      created_at: '2026-11-17T10:00:00Z',
      ring_deadline: '2026-11-17T10:01:00Z',
      ended_at: null,
      reason: null,
    },
    incoming: true,
    selected: false,
    pending: false,
    media: 'idle',
    muted: false,
    error: null,
    ...view,
  };
  return {
    subscribe: () => () => undefined,
    getSnapshot: () => state,
    accept: vi.fn(),
    reject: vi.fn(),
    end: vi.fn(),
    mute: vi.fn(),
    dismiss: vi.fn(),
    video: () => undefined,
  } as unknown as PrivateCallSession;
}

const names = async () =>
  new Map([
    [
      'other',
      { displayName: 'Beto', avatarUrl: 'https://cdn.example/beto.png' },
    ],
  ]);

describe('voice room names', () => {
  async function joinWith(roster: VoiceChannelPresence, others: object[]) {
    const socket = mountRoom(roster);
    await user.click(screen.getByRole('button', { name: 'Unirme al canal' }));
    await act(async () => socket.emit({ type: 'connected' }));
    const join = socket.sent.find((command) => command.type === 'voice_join')!;
    const own = { participant_id: OWN, user_id: USER, muted: true };
    await act(async () => {
      socket.emit({
        type: 'voice_joined',
        request_id: join.request_id,
        server_id: SERVER,
        channel_id: CHANNEL,
        participant: own,
      });
      socket.emit({
        type: 'voice_participants',
        server_id: SERVER,
        channel_id: CHANNEL,
        participants: [own, ...others],
      });
    });
  }

  it('names the user from their own profile before presence lists them', async () => {
    await joinWith({ status: 'ready', participants: [] }, []);
    expect(screen.getByText('Ana (vos)')).toBeInTheDocument();
    expect(screen.queryByText(/Participante/)).not.toBeInTheDocument();
  });

  it('shows a placeholder, not a name, while a name is being looked up', async () => {
    const other = {
      participant_id: '40000000-0000-4000-8000-000000000006',
      user_id: '30000000-0000-4000-8000-000000000002',
      muted: false,
    };
    await joinWith(
      {
        status: 'loading',
        participants: [
          { ...other, displayName: 'Participante', namePending: true },
        ],
      },
      [other],
    );
    expect(screen.getByText('Cargando nombre…')).toBeInTheDocument();
    expect(screen.queryByText(/Participante/)).not.toBeInTheDocument();
  });
});

describe('private calls', () => {
  it('rings with accept and reject and shows the caller avatar', async () => {
    const owner = fakeCall({});
    const { container } = render(<CallView owner={owner} names={names} />);
    expect(
      await screen.findByRole('alertdialog', {
        name: 'Llamada entrante de Beto',
      }),
    ).toBeInTheDocument();
    expect(
      container.querySelector('img[src="https://cdn.example/beto.png"]'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Atender' }));
    await user.click(screen.getByRole('button', { name: 'Rechazar' }));
    expect(owner.accept).toHaveBeenCalled();
    expect(owner.reject).toHaveBeenCalled();
  });

  it('controls an active call and dismisses a finished one', async () => {
    const active = fakeCall({
      incoming: false,
      selected: true,
      media: 'connected',
    });
    Object.assign(active.getSnapshot().call!, { state: 'active' });
    const { unmount } = render(<CallView owner={active} names={names} />);
    expect(screen.getByRole('status')).toHaveTextContent('Llamada conectada');
    await user.click(
      screen.getByRole('button', { name: 'Silenciar micrófono' }),
    );
    await user.click(screen.getByRole('button', { name: 'Cortar' }));
    expect(active.mute).toHaveBeenCalled();
    expect(active.end).toHaveBeenCalled();
    unmount();

    const ended = fakeCall({ incoming: false, selected: true });
    Object.assign(ended.getSnapshot().call!, {
      state: 'ended',
      reason: 'rejected',
    });
    render(<CallView owner={ended} names={names} />);
    expect(screen.getByRole('status')).toHaveTextContent('Llamada rechazada');
    await user.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(ended.dismiss).toHaveBeenCalled();
  });

  it('offers no call button without the calls provider', () => {
    const { container } = render(<StartCallButton conversationId="d1" />);
    expect(container).toBeEmptyDOMElement();
  });
});
