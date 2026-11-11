import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VoiceRoomSnapshot } from './voiceRoom';
import { VoiceChannel } from './VoiceChannel';
import { VoiceSessionProvider } from './VoiceSession';
import { VoicePresenceList } from '../servers/VoicePresenceList';

const runtime = vi.hoisted(() => ({
  attempts: [] as {
    join: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    leave: ReturnType<typeof vi.fn>;
    setMuted: ReturnType<typeof vi.fn>;
    setDeafened: ReturnType<typeof vi.fn>;
    setCamera: ReturnType<typeof vi.fn>;
    setScreen: ReturnType<typeof vi.fn>;
    setParticipantMuted: ReturnType<typeof vi.fn>;
    options: {
      initialMuted?: boolean;
      initialDeafened?: boolean;
      onChange: (snapshot: VoiceRoomSnapshot) => void;
    };
  }[],
}));
vi.mock('../../core/config', () => ({
  loadWebConfig: () => ({ apiBaseUrl: 'https://gateway.example.test' }),
}));
vi.mock('./voiceRoom', () => ({
  WebVoiceRoom: class {
    constructor(
      readonly options: (typeof runtime.attempts)[number]['options'],
    ) {
      runtime.attempts.push(this);
    }
    setMuted = vi.fn();
    setDeafened = vi.fn();
    setCamera = vi.fn();
    setScreen = vi.fn();
    setParticipantMuted = vi.fn();
    join = vi.fn(async () => this.emit('connecting'));
    close = vi.fn(() => this.emit('idle'));
    leave = vi.fn(() => this.emit('left'));
    emit(status: VoiceRoomSnapshot['status']) {
      this.options.onChange({
        status,
        locallyMutedParticipants: new Set(),
        participants: [],
        remoteStreams: new Map(),
        microphone: {
          muted: false,
          trackAvailable: true,
          announcement: 'confirmed',
        },
        connectedPeers: 0,
      });
    }
  },
}));

const back = vi.fn();
function mount(entryDisabled = false) {
  return render(
    <VoiceChannel
      serverId="server"
      channelId="channel"
      serverName="Servidor"
      channelName="Sala"
      refreshSession={vi.fn()}
      back={back}
      entryDisabled={entryDisabled}
    />,
  );
}
beforeEach(() => {
  runtime.attempts.length = 0;
  vi.clearAllMocks();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Web voice controls', () => {
  it('disables entry while navigation cannot be refreshed', () => {
    mount(true);
    const join = screen.getByRole('button', { name: 'Unirme a voz' });
    expect((join as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(join);
    expect(runtime.attempts).toHaveLength(0);
  });
  it('leaves without navigating, clears playback, ignores late state and allows a fresh join', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Unirme a voz' }));
    await act(async () => {
      runtime.attempts[0].options.onChange({
        status: 'joined',
        locallyMutedParticipants: new Set(),
        participants: [],
        remoteStreams: new Map([['peer', {} as MediaStream]]),
        microphone: {
          muted: false,
          trackAvailable: true,
          announcement: 'confirmed',
        },
        connectedPeers: 1,
      });
    });
    const audio = screen.getByLabelText(
      'Audio de otro participante',
    ) as HTMLAudioElement;
    expect(audio.srcObject).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Salir de voz' }));
    expect(runtime.attempts[0].leave).toHaveBeenCalledOnce();
    expect(back).not.toHaveBeenCalled();
    expect(audio.srcObject).toBeNull();
    expect(
      screen.queryByLabelText('Audio de otro participante'),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unirme a voz' })).toBeEnabled();
    await act(async () => {
      runtime.attempts[0].options.onChange({
        status: 'joined',
        locallyMutedParticipants: new Set(),
        participants: [],
        remoteStreams: new Map(),
        microphone: {
          muted: false,
          trackAvailable: true,
          announcement: 'confirmed',
        },
        connectedPeers: 1,
      });
    });
    expect(
      screen.queryByRole('button', { name: 'Salir de voz' }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Unirme a voz' }));
    expect(runtime.attempts).toHaveLength(2);
  });

  it('cancels a pending join and closes the current attempt on navigation', () => {
    const { unmount } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Unirme a voz' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar unión' }));
    expect(runtime.attempts[0].leave).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Unirme a voz' }));
    unmount();
    expect(runtime.attempts[1].leave).toHaveBeenCalledOnce();
  });
});

it('renders local pending/failure separately from the roster and retains mute on rejoin', async () => {
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Unirme a voz' }));
  const attempt = runtime.attempts[0];
  const snapshot: VoiceRoomSnapshot = {
    status: 'joined',
    connectedPeers: 1,
    remoteStreams: new Map(),
    locallyMutedParticipants: new Set(),
    participants: [{ participant_id: 'peer', user_id: 'other', muted: true }],
    microphone: {
      muted: false,
      trackAvailable: true,
      announcement: 'confirmed',
    },
  };
  await act(async () => attempt.options.onChange(snapshot));
  expect(
    screen.getByRole('img', { name: 'Micrófono silenciado' }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Silenciar micrófono' }));
  expect(attempt.setMuted).toHaveBeenCalledWith(true);
  await act(async () =>
    attempt.options.onChange({
      ...snapshot,
      microphone: {
        muted: true,
        trackAvailable: true,
        announcement: 'pending',
      },
    }),
  );
  expect(
    screen.getByRole('button', { name: 'Reactivar micrófono' }),
  ).toBeDisabled();
  expect(
    screen.getByRole('button', { name: 'Reactivar micrófono' }),
  ).toBeInTheDocument();
  await act(async () =>
    attempt.options.onChange({
      ...snapshot,
      microphone: {
        muted: true,
        trackAvailable: true,
        announcement: 'error',
        error: 'No pudimos confirmar el aviso.',
      },
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar aviso' }));
  expect(attempt.setMuted).toHaveBeenLastCalledWith(true);
  fireEvent.click(screen.getByRole('button', { name: 'Reactivar micrófono' }));
  expect(attempt.setMuted).toHaveBeenLastCalledWith(false);
  // Failure/cleanup snapshots from the real controller retain the local choice.
  await act(async () =>
    attempt.options.onChange({
      ...snapshot,
      status: 'error',
      microphone: { muted: true, trackAvailable: false, announcement: 'idle' },
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar voz' }));
  expect(runtime.attempts[1].options.initialMuted).toBe(true);
});

it('keeps local mute available while unmute is awaiting confirmation', async () => {
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Unirme a voz' }));
  const attempt = runtime.attempts[0];
  await act(async () =>
    attempt.options.onChange({
      status: 'joined',
      connectedPeers: 1,
      locallyMutedParticipants: new Set(),
      participants: [],
      remoteStreams: new Map(),
      microphone: {
        muted: false,
        trackAvailable: true,
        announcement: 'pending',
      },
    }),
  );
  const mute = screen.getByRole('button', { name: 'Silenciar micrófono' });
  expect(mute).toBeEnabled();
  fireEvent.click(mute);
  expect(attempt.setMuted).toHaveBeenCalledWith(true);
});

it('offers local mute only for remote participants and reflects unmute', async () => {
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Unirme a voz' }));
  const attempt = runtime.attempts[0];
  const snapshot: VoiceRoomSnapshot = {
    status: 'joined',
    participantId: 'self',
    connectedPeers: 1,
    participants: [
      { participant_id: 'self', user_id: 'me' },
      { participant_id: 'peer', user_id: 'other' },
    ],
    remoteStreams: new Map(),
    locallyMutedParticipants: new Set(),
    microphone: {
      muted: false,
      trackAvailable: true,
      announcement: 'confirmed',
    },
  };
  await act(async () => attempt.options.onChange(snapshot));
  expect(
    screen.getAllByRole('button', {
      name: 'Opciones de audio de Participante sin nombre',
    }),
  ).toHaveLength(1);
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Opciones de audio de Participante sin nombre',
    }),
  );
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Silenciar para mí Participante sin nombre',
    }),
  );
  expect(attempt.setParticipantMuted).toHaveBeenCalledWith('peer', true);
  await act(async () =>
    attempt.options.onChange({
      ...snapshot,
      locallyMutedParticipants: new Set(['peer']),
    }),
  );
  const unmute = screen.getByRole('button', {
    name: 'Volver a oír Participante sin nombre',
  });
  expect(unmute).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(unmute);
  expect(attempt.setParticipantMuted).toHaveBeenCalledWith('peer', false);
  expect(attempt.setMuted).not.toHaveBeenCalled();
});

describe('Web voice permission recovery', () => {
  const permissionSnapshot = (error: string): VoiceRoomSnapshot => ({
    status: 'error',
    locallyMutedParticipants: new Set(),
    participants: [],
    remoteStreams: new Map(),
    microphone: {
      muted: false,
      trackAvailable: false,
      announcement: 'idle',
    },
    connectedPeers: 0,
    error,
  });

  it('shows an accessible permission denial and retries with a fresh room', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Unirme a voz' }));
    await act(async () => {
      runtime.attempts[0].options.onChange(
        permissionSnapshot('No tenés permiso para hablar en este canal.'),
      );
    });

    expect(screen.getByRole('alert')).toHaveTextContent(
      'No tenés permiso para hablar en este canal.',
    );
    expect(screen.getByRole('alert')).not.toHaveTextContent('mute');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar voz' }));
    expect(runtime.attempts).toHaveLength(2);
    expect(runtime.attempts[0].leave).toHaveBeenCalledOnce();
    expect(runtime.attempts[1].join).toHaveBeenCalledOnce();
  });

  it('offers the same fresh retry after active access is revoked', async () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Unirme a voz' }));
    await act(async () => {
      runtime.attempts[0].options.onChange({
        ...permissionSnapshot(''),
        status: 'joined',
        microphone: {
          muted: false,
          trackAvailable: true,
          announcement: 'confirmed',
        },
      });
      runtime.attempts[0].options.onChange(
        permissionSnapshot('Perdiste acceso para hablar. Volvé a intentarlo.'),
      );
    });

    expect(screen.getByRole('alert')).toHaveTextContent('Perdiste acceso');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar voz' }));
    expect(runtime.attempts).toHaveLength(2);
  });
});

it('joins summaries by user ID and refreshes cards without replacing the voice attempt', async () => {
  const people = [
    {
      participant_id: 'observer-self',
      user_id: 'ana',
      displayName: 'Ana',
      avatarUrl: 'https://images.test/ana.png',
    },
    {
      participant_id: 'observer-peer',
      user_id: 'bruno',
      displayName: 'Bruno',
      avatarUrl: 'https://images.test/bruno.png',
    },
  ];
  const props = {
    serverId: 'server',
    channelId: 'channel',
    serverName: 'Servidor',
    channelName: 'Sala',
    refreshSession: vi.fn(),
  };
  const view = render(
    <VoiceChannel
      {...props}
      presence={{ status: 'ready', participants: people }}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Unirme a voz' }));
  const attempt = runtime.attempts[0];
  await act(async () =>
    attempt.options.onChange({
      status: 'joined',
      participantId: 'call-self',
      connectedPeers: 1,
      remoteStreams: new Map(),
      locallyMutedParticipants: new Set(),
      participants: [
        { participant_id: 'call-self', user_id: 'ana' },
        { participant_id: 'call-peer', user_id: 'bruno' },
      ],
      microphone: {
        muted: false,
        trackAvailable: true,
        announcement: 'confirmed',
      },
    }),
  );
  expect(screen.getByRole('listitem', { name: 'Ana' })).toHaveTextContent(
    'Vos',
  );
  expect(
    screen.getByRole('listitem', { name: 'Bruno' }).querySelector('img')?.src,
  ).toBe('https://images.test/bruno.png');
  view.rerender(
    <VoiceChannel
      {...props}
      presence={{
        status: 'ready',
        participants: [
          { ...people[0], displayName: 'Ana nueva', avatarUrl: null },
          {
            ...people[1],
            displayName: 'Bruno nuevo',
            avatarUrl: 'https://images.test/new.png',
          },
        ],
      }}
    />,
  );
  expect(
    screen.getByRole('listitem', { name: 'Ana nueva' }).querySelector('img'),
  ).toBeNull();
  expect(
    screen.getByRole('listitem', { name: 'Bruno nuevo' }).querySelector('img')
      ?.src,
  ).toBe('https://images.test/new.png');
  expect(runtime.attempts).toHaveLength(1);
  expect(attempt.leave).not.toHaveBeenCalled();
  expect(attempt.close).not.toHaveBeenCalled();
});

it('renders updated voice topics without replacing the active attempt', () => {
  const show = (topic?: string) => (
    <VoiceChannel
      serverId="server"
      channelId="channel"
      serverName="Servidor"
      channelName="Sala"
      channelTopic={topic}
      refreshSession={back}
    />
  );
  const view = render(show('Escuchamos música'));
  expect(screen.getByText('Escuchamos música')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Unirme a voz' }));
  view.rerender(show('Nuevo tema'));
  expect(screen.getByText('Nuevo tema')).toBeInTheDocument();
  expect(runtime.attempts).toHaveLength(1);
  expect(runtime.attempts[0].leave).not.toHaveBeenCalled();
  view.rerender(show());
  expect(view.container.querySelector('.channel-topic')).toBeNull();
});

it('keeps accessible speaking feedback per participation in cards and navigation', async () => {
  const participants = [
    { participant_id: 'self', user_id: 'same-account', displayName: 'Ana' },
    {
      participant_id: 'other-tab',
      user_id: 'same-account',
      displayName: 'Ana',
    },
  ];
  const presence = { status: 'ready' as const, participants };
  const refreshSession = vi.fn();
  function Workspace({ channelId = 'channel' }: { channelId?: string }) {
    return (
      <VoiceSessionProvider refreshSession={refreshSession}>
        <VoiceChannel
          serverId="server"
          channelId={channelId}
          serverName="Servidor"
          channelName="Sala"
          refreshSession={refreshSession}
          presence={presence}
        />
        <VoicePresenceList
          state={presence}
          serverId="server"
          channelId="channel"
        />
      </VoiceSessionProvider>
    );
  }
  const view = render(<Workspace />);
  expect(screen.queryByLabelText('Ana, Hablando')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Unirme a voz' }));
  const snapshot: VoiceRoomSnapshot = {
    status: 'joined',
    participantId: 'self',
    participants,
    connectedPeers: 1,
    remoteStreams: new Map(),
    locallyMutedParticipants: new Set(),
    speakingParticipants: new Set(['other-tab']),
    microphone: {
      muted: false,
      trackAvailable: true,
      announcement: 'confirmed',
    },
  };
  const publish = async (state: VoiceRoomSnapshot) => {
    await act(async () => runtime.attempts.at(-1)!.options.onChange(state));
  };
  await publish(snapshot);
  const cards = () =>
    within(screen.getByRole('list', { name: 'Participantes en la llamada' }));
  const rows = () =>
    within(screen.getByRole('list', { name: 'Participantes en voz' }));
  expect(cards().getByRole('listitem', { name: 'Ana' })).toHaveTextContent(
    'Vos',
  );
  expect(
    cards()
      .getByRole('listitem', { name: 'Ana, Hablando' })
      .querySelector('[data-speaking="true"]'),
  ).toBeInTheDocument();
  expect(
    rows().getByRole('listitem', { name: 'Ana, Hablando' }),
  ).toHaveAttribute('data-speaking', 'true');

  await publish({
    ...snapshot,
    speakingParticipants: new Set(['self']),
    microphone: { ...snapshot.microphone, muted: true },
  });
  expect(screen.queryByLabelText('Ana, Hablando')).not.toBeInTheDocument();
  await publish({
    ...snapshot,
    participants: [participants[0], { ...participants[1], muted: true }],
  });
  // The call roster and observer feed update independently; each surface uses
  // its own mute announcement, and both stop when the measured audio stops.
  expect(
    cards().queryByRole('listitem', { name: 'Ana, Hablando' }),
  ).not.toBeInTheDocument();
  await publish({ ...snapshot, speakingParticipants: new Set() });
  expect(screen.queryByLabelText('Ana, Hablando')).not.toBeInTheDocument();
  await publish({ ...snapshot, participants: [participants[0]] });
  expect(
    cards().queryByRole('listitem', { name: 'Ana, Hablando' }),
  ).not.toBeInTheDocument();

  await publish(snapshot);
  view.rerender(<Workspace channelId="another-room" />);
  expect(runtime.attempts).toHaveLength(1);
  expect(runtime.attempts[0].leave).not.toHaveBeenCalled();
  expect(
    cards().queryByRole('listitem', { name: 'Ana, Hablando' }),
  ).not.toBeInTheDocument();
  expect(
    rows().getByRole('listitem', { name: 'Ana, Hablando' }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Unirme a voz' }));
  expect(runtime.attempts[0].leave).toHaveBeenCalledOnce();
  expect(runtime.attempts).toHaveLength(2);
  expect(screen.queryByLabelText('Ana, Hablando')).not.toBeInTheDocument();
  await act(async () => runtime.attempts[0].options.onChange(snapshot));
  expect(screen.queryByLabelText('Ana, Hablando')).not.toBeInTheDocument();
  view.unmount();
  expect(runtime.attempts[1].leave).toHaveBeenCalledOnce();
});

it('routes camera controls through the existing call owner without changing microphone mute', () => {
  const view = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Unirme a voz' }));
  const room = runtime.attempts[0];
  act(() =>
    room.options.onChange({
      status: 'joined',
      participants: [],
      remoteStreams: new Map(),
      locallyMutedParticipants: new Set(),
      connectedPeers: 0,
      microphone: {
        muted: true,
        trackAvailable: true,
        announcement: 'confirmed',
      },
      camera: { status: 'off', pending: false },
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Activar cámara' }));
  expect(room.setCamera).toHaveBeenCalledWith(true);
  expect(room.setMuted).not.toHaveBeenCalled();
  view.unmount();
  expect(room.leave).toHaveBeenCalled();
});

it('shows screen and camera together, removes stopped screen frames, and routes screen controls independently', () => {
  const view = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Unirme a voz' }));
  const room = runtime.attempts[0];
  const camera = {} as MediaStream;
  const sharedScreen = {} as MediaStream;
  const snapshot: VoiceRoomSnapshot = {
    status: 'joined',
    participantId: 'self',
    participants: [{ participant_id: 'self', user_id: 'user' }],
    remoteStreams: new Map(),
    locallyMutedParticipants: new Set(),
    connectedPeers: 0,
    microphone: {
      muted: true,
      canSpeak: false,
      trackAvailable: false,
      announcement: 'confirmed',
    },
    camera: { status: 'on', pending: false },
    localCamera: camera,
    screen: { status: 'on', pending: false },
    localScreen: sharedScreen,
  };
  act(() => room.options.onChange(snapshot));
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  expect(screen.getByLabelText<HTMLVideoElement>('Tu pantalla').srcObject).toBe(
    sharedScreen,
  );
  expect(screen.getByLabelText<HTMLVideoElement>('Tu cámara').srcObject).toBe(
    camera,
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Dejar de compartir pantalla' }),
  );
  expect(room.setScreen).toHaveBeenCalledWith(false);
  expect(room.setCamera).not.toHaveBeenCalled();
  expect(room.setMuted).not.toHaveBeenCalled();
  const stoppedView = screen.getByLabelText<HTMLVideoElement>('Tu pantalla');
  act(() =>
    room.options.onChange({
      ...snapshot,
      screen: { status: 'off', pending: false },
      localScreen: undefined,
    }),
  );
  expect(screen.queryByLabelText('Tu pantalla')).not.toBeInTheDocument();
  expect(stoppedView.srcObject).toBeNull();
  expect(screen.getByLabelText('Tu cámara')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Compartir pantalla' }));
  expect(room.setScreen).toHaveBeenLastCalledWith(true);
  view.unmount();
  expect(room.leave).toHaveBeenCalledOnce();
});

it('uses the remote declaration for headset/mic badges in previews, joined cards and sidebar rows', async () => {
  const remote = {
    participant_id: 'remote',
    user_id: 'other',
    displayName: 'Bruno',
    muted: true,
    deafened: true,
  };
  const refreshSession = vi.fn();
  function Workspace({ person = remote }) {
    const presence = { status: 'ready' as const, participants: [person] };
    return (
      <VoiceSessionProvider refreshSession={refreshSession}>
        <VoiceChannel
          serverId="server"
          channelId="channel"
          serverName="Server"
          channelName="Voice"
          refreshSession={refreshSession}
          presence={presence}
        />
        <VoicePresenceList
          state={presence}
          serverId="server"
          channelId="channel"
        />
      </VoiceSessionProvider>
    );
  }
  const view = render(<Workspace />);
  expect(
    screen.getByRole('img', { name: 'Audio y micrófono silenciados' }),
  ).toBeInTheDocument();
  expect(
    screen.getByTitle('Audio y micrófono silenciados'),
  ).toBeInTheDocument();
  expect(screen.queryByTitle('Micrófono silenciado')).not.toBeInTheDocument();
  expect(runtime.attempts).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Unirme a voz' }));
  const attempt = runtime.attempts[0];
  const state: VoiceRoomSnapshot = {
    status: 'joined',
    participantId: 'self',
    participants: [remote],
    connectedPeers: 1,
    remoteStreams: new Map(),
    locallyMutedParticipants: new Set(),
    microphone: {
      muted: false,
      deafened: false,
      trackAvailable: true,
      announcement: 'confirmed',
    },
  };
  await act(async () => attempt.options.onChange(state));
  expect(
    screen.getByRole('img', { name: 'Audio y micrófono silenciados' }),
  ).toBeInTheDocument();
  expect(
    screen.getByTitle('Audio y micrófono silenciados'),
  ).toBeInTheDocument();
  for (const muted of [true, false]) {
    const person = { ...remote, deafened: false, muted };
    view.rerender(<Workspace person={person} />);
    await act(async () =>
      attempt.options.onChange({ ...state, participants: [person] }),
    );
    expect(
      screen.queryByTitle('Audio y micrófono silenciados'),
    ).not.toBeInTheDocument();
    expect(screen.queryAllByTitle('Micrófono silenciado')).toHaveLength(
      muted ? 1 : 0,
    );
    expect(
      screen.queryAllByRole('img', { name: 'Micrófono silenciado' }),
    ).toHaveLength(muted ? 1 : 0);
  }
  fireEvent.click(screen.getByRole('button', { name: 'Silenciar a todos' }));
  expect(attempt.setDeafened).toHaveBeenCalledWith(true);
});

it('retains silence during navigation and retry, but retires it on replacement and explicit leave', async () => {
  const refreshSession = vi.fn();
  function Workspace({ channelId = 'channel' }) {
    return (
      <VoiceSessionProvider refreshSession={refreshSession}>
        <VoiceChannel
          serverId="server"
          channelId={channelId}
          serverName="Server"
          channelName="Voice"
          refreshSession={refreshSession}
        />
      </VoiceSessionProvider>
    );
  }
  const view = render(<Workspace />);
  fireEvent.click(screen.getByRole('button', { name: 'Unirme a voz' }));
  const first = runtime.attempts[0];
  const state: VoiceRoomSnapshot = {
    status: 'joined',
    participantId: 'self',
    participants: [],
    connectedPeers: 0,
    remoteStreams: new Map(),
    locallyMutedParticipants: new Set(),
    microphone: {
      muted: true,
      deafened: true,
      trackAvailable: true,
      announcement: 'pending',
    },
  };
  await act(async () => first.options.onChange(state));
  view.rerender(<Workspace channelId="other" />);
  expect(first.leave).not.toHaveBeenCalled();
  view.rerender(<Workspace />);
  expect(
    screen.getByRole('button', { name: 'Volver a escuchar' }),
  ).toHaveAttribute('aria-pressed', 'true');
  await act(async () => first.options.onChange({ ...state, status: 'error' }));
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar voz' }));
  expect(runtime.attempts[1].options).toMatchObject({
    initialMuted: true,
    initialDeafened: true,
  });
  await act(async () =>
    first.options.onChange({
      ...state,
      microphone: { ...state.microphone, deafened: false },
    }),
  );
  await act(async () => runtime.attempts[1].options.onChange(state));
  view.rerender(<Workspace channelId="other" />);
  fireEvent.click(screen.getByRole('button', { name: 'Unirme a voz' }));
  expect(runtime.attempts[2].options.initialDeafened).toBe(false);
  await act(async () => runtime.attempts[2].options.onChange(state));
  fireEvent.click(screen.getByRole('button', { name: 'Salir de voz' }));
  fireEvent.click(screen.getByRole('button', { name: 'Unirme a voz' }));
  expect(runtime.attempts[3].options.initialDeafened).toBe(false);
  view.unmount();
  expect(runtime.attempts[3].leave).toHaveBeenCalled();
});
