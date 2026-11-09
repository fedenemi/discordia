import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceChannel } from './VoiceChannel';
import type { MobileVoiceSnapshot } from './mobileVoiceRoom';

const runtime = vi.hoisted(() => ({
  blurCallbacks: new Set<() => void>(),
  attempts: [] as {
    join: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    leave: ReturnType<typeof vi.fn>;
    setMuted: ReturnType<typeof vi.fn>;
    setCamera: ReturnType<typeof vi.fn>;
    setScreen: ReturnType<typeof vi.fn>;
    keepsScreenCallAlive: ReturnType<typeof vi.fn>;
    isNativeVisible: ReturnType<typeof vi.fn>;
    setParticipantMuted: ReturnType<typeof vi.fn>;
    options: {
      initialMuted?: boolean;
      serverId: string;
      channelId: string;
      onChange: (state: MobileVoiceSnapshot) => void;
    };
  }[],
  background: undefined as ((state: string) => void) | undefined,
  blur: undefined as (() => void) | undefined,
  remove: vi.fn(),
}));

vi.mock('../../core/mobileVoicePresenceAdapter', () => ({
  mobileVoicePresenceAdapter: undefined,
}));
vi.mock('react-native-webrtc', () => ({
  RTCView: (props: Record<string, unknown>) => createElement('RTCView', props),
}));
vi.mock('./mobileVoiceRoom', () => ({
  MobileVoiceRoom: class {
    leave = vi.fn(() => {
      this.options.onChange({
        status: 'left',
        locallyMutedParticipants: new Set(),
        speakingParticipants: new Set(),
        participants: [],
        connectedPeers: 0,
        video: {
          screen: { status: 'off', pending: false },
          remoteScreenUrls: new Map(),
          camera: { status: 'off', pending: false },
          remoteCameraUrls: new Map(),
        },
        microphone: { muted: false, trackAvailable: false, announcement: 'idle' },
      });
    });
    setMuted = vi.fn();
    setCamera = vi.fn();
    setScreen = vi.fn();
    keepsScreenCallAlive = vi.fn(() => false);
    isNativeVisible = vi.fn(() => false);
    setParticipantMuted = vi.fn();
    join = vi.fn(async () => {
      this.options.onChange({
        status: 'connecting',
        locallyMutedParticipants: new Set(),
        speakingParticipants: new Set(),
        participants: [],
        video: {
          screen: { status: 'off', pending: false },
          remoteScreenUrls: new Map(),
          camera: { status: 'off', pending: false },
          remoteCameraUrls: new Map(),
        },
        microphone: { muted: false, trackAvailable: true, announcement: 'confirmed' },
        connectedPeers: 0,
      });
    });
    close = vi.fn((error?: string) => {
      this.options.onChange({
        status: 'idle',
        locallyMutedParticipants: new Set(),
        speakingParticipants: new Set(),
        participants: [],
        video: {
          screen: { status: 'off', pending: false },
          remoteScreenUrls: new Map(),
          camera: { status: 'off', pending: false },
          remoteCameraUrls: new Map(),
        },
        microphone: { muted: false, trackAvailable: true, announcement: 'confirmed' },
        connectedPeers: 0,
        error,
      });
    });
    constructor(readonly options: (typeof runtime.attempts)[number]['options']) {
      runtime.attempts.push(this);
    }
  },
}));
vi.mock('../../core/mobileGatewaySession', () => ({
  mobileGatewaySession: { refresh: vi.fn() },
}));
vi.mock('../../core/config', () => ({
  loadMobileConfig: () => ({ apiBaseUrl: 'https://gateway.example.test' }),
}));
vi.mock('expo-router', async () => {
  const { useEffect } = await import('react');
  return {
    useFocusEffect: (callback: () => () => void) =>
      useEffect(() => {
        const cleanup = callback();
        runtime.blurCallbacks.add(cleanup);
        runtime.blur = () => runtime.blurCallbacks.forEach(callback => callback());
        return () => {
          runtime.blurCallbacks.delete(cleanup);
          cleanup();
        };
      }, [callback]),
  };
});
vi.mock('react-native', async () => {
  const { nativePresentation } = await import('../../../tests/nativePresentation');
  function host(name: string) {
    return function Host({
      children,
      ...props
    }: PropsWithChildren<Record<string, unknown>>) {
      return createElement(name, props, children);
    };
  }
  return {
    ...nativePresentation,
    Text: host('Text'),
    View: host('View'),
    ScrollView: host('ScrollView'),
    Pressable: host('Pressable'),
    ActivityIndicator: host('ActivityIndicator'),
    StyleSheet: { create: (value: unknown) => value },
    AppState: {
      currentState: 'active',
      addEventListener: (_: string, callback: (state: string) => void) => {
        runtime.background = callback;
        return { remove: runtime.remove };
      },
    },
  };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
function text(instance: TestInstance, value: string) {
  return (
    instance.props.accessibilityLabel === value ||
    instance
      .queryAll(node => node.type === 'Text')
      .some(node => node.children.join('') === value) ||
    instance.queryAll(node => node.props.accessibilityLabel === value).length > 0
  );
}
function allText(instance: TestInstance) {
  return instance
    .queryAll(node => node.type === 'Text')
    .map(node => node.children.join(''))
    .join(' ');
}
async function press(label: string) {
  await act(async () => {
    const button = root.container
      .queryAll(node => node.type === 'Pressable')
      .find(node => node.props.accessibilityLabel === label || text(node, label));
    if (!button) throw new Error(`Missing button: ${label}`);
    const action = button.props.onPress as () => void;
    action();
  });
}
async function mount(channelId = 'voice-1', back = vi.fn(), entryDisabled = false) {
  await act(async () => {
    root = createRoot({ textComponentTypes: ['Text'] });
    root.render(
      <VoiceChannel
        key={channelId}
        serverId="server-1"
        channelId={channelId}
        channelName="Sala"
        channelTopic="Tema de la sala"
        back={back}
        entryDisabled={entryDisabled}
      />,
    );
  });
}
beforeEach(() => {
  runtime.attempts.length = 0;
  vi.clearAllMocks();
});
afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
});

describe('Android voice screen', () => {
  it('disables entry while navigation cannot be refreshed', async () => {
    await mount('voice-1', vi.fn(), true);
    expect(text(root.container, 'Tema de la sala')).toBe(true);
    const join = root.container.queryAll(
      node => node.type === 'Pressable' && text(node, 'Unirme a voz'),
    )[0];
    expect(join.props.disabled).toBe(true);
    expect(runtime.attempts).toHaveLength(0);
  });
  it('leaves without navigating or accepting late events and permits a fresh join', async () => {
    const back = vi.fn();
    await mount('voice-1', back);
    await press('Unirme a voz');
    await act(async () => {
      runtime.attempts[0].options.onChange({
        status: 'joined',
        locallyMutedParticipants: new Set(),
        speakingParticipants: new Set(),
        participants: [],
        video: {
          screen: { status: 'off', pending: false },
          remoteScreenUrls: new Map(),
          camera: { status: 'off', pending: false },
          remoteCameraUrls: new Map(),
        },
        microphone: { muted: false, trackAvailable: true, announcement: 'confirmed' },
        connectedPeers: 1,
      });
    });
    await press('Salir de voz');
    expect(runtime.attempts[0].leave).toHaveBeenCalledOnce();
    expect(back).not.toHaveBeenCalled();
    expect(text(root.container, 'Desconectado')).toBe(true);
    await act(async () => {
      runtime.attempts[0].options.onChange({
        status: 'joined',
        locallyMutedParticipants: new Set(),
        speakingParticipants: new Set(),
        participants: [],
        video: {
          screen: { status: 'off', pending: false },
          remoteScreenUrls: new Map(),
          camera: { status: 'off', pending: false },
          remoteCameraUrls: new Map(),
        },
        microphone: { muted: false, trackAvailable: true, announcement: 'confirmed' },
        connectedPeers: 1,
      });
    });
    expect(text(root.container, 'Participantes: 0')).toBe(false);
    await press('Unirme a voz');
    expect(runtime.attempts).toHaveLength(2);
  });

  it('can cancel a pending join without leaving the screen', async () => {
    await mount();
    await press('Unirme a voz');
    await press('Cancelar unión');
    expect(runtime.attempts[0].leave).toHaveBeenCalledOnce();
    expect(text(root.container, 'Unirme a voz')).toBe(true);
  });
  it('requires explicit join and blocks another join while admission is pending', async () => {
    await mount();
    expect(runtime.attempts).toHaveLength(0);
    await press('Unirme a voz');
    expect(runtime.attempts[0].join).toHaveBeenCalledOnce();
    const button = root.container
      .queryAll(node => node.type === 'Pressable')
      .find(node => text(node, 'Conectando…'));
    expect(button?.props.disabled).toBe(true);
    expect(text(root.container, 'Conectando…')).toBe(true);
  });

  it('renders admission and audio connections as different states', async () => {
    await mount();
    await press('Unirme a voz');
    await act(async () => {
      runtime.attempts[0].options.onChange({
        status: 'joined',
        locallyMutedParticipants: new Set(),
        speakingParticipants: new Set(),
        participants: [{ participant_id: 'peer-1', user_id: 'user-1' }],
        video: {
          screen: { status: 'off', pending: false },
          remoteScreenUrls: new Map(),
          camera: { status: 'off', pending: false },
          remoteCameraUrls: new Map(),
        },
        microphone: { muted: false, trackAvailable: true, announcement: 'confirmed' },
        connectedPeers: 0,
      });
    });
    expect(
      root.container.queryAll(
        node =>
          node.type === 'View' &&
          node.props.accessibilityLabel === 'Participantes de voz',
      ),
    ).toHaveLength(1);
    expect(text(root.container, 'Participante 1')).toBe(true);
    expect(text(root.container, 'Conexiones de audio: 0')).toBe(false);
    expect(text(root.container, 'Unirme a voz')).toBe(false);
  });

  it('shows permission denial without claiming a mute and retries with a fresh room', async () => {
    await mount();
    await press('Unirme a voz');
    await act(async () => {
      runtime.attempts[0].options.onChange({
        status: 'error',
        locallyMutedParticipants: new Set(),
        speakingParticipants: new Set(),
        participants: [],
        video: {
          screen: { status: 'off', pending: false },
          remoteScreenUrls: new Map(),
          camera: { status: 'off', pending: false },
          remoteCameraUrls: new Map(),
        },
        microphone: {
          muted: false,
          trackAvailable: false,
          announcement: 'idle',
        },
        connectedPeers: 0,
        error: 'No tenés permiso para hablar en este canal.',
      });
    });
    expect(text(root.container, 'No tenés permiso para hablar en este canal.')).toBe(
      true,
    );
    expect(allText(root.container).toLowerCase()).not.toContain('mute');
    await press('Unirme a voz');
    expect(runtime.attempts).toHaveLength(2);
    expect(runtime.attempts[0].close).toHaveBeenCalledOnce();
    expect(runtime.attempts[1].join).toHaveBeenCalledOnce();
  });

  it('offers a fresh permission decision after active access is revoked', async () => {
    await mount();
    await press('Unirme a voz');
    await act(async () => {
      runtime.attempts[0].options.onChange({
        status: 'joined',
        locallyMutedParticipants: new Set(),
        speakingParticipants: new Set(),
        participants: [],
        video: {
          screen: { status: 'off', pending: false },
          remoteScreenUrls: new Map(),
          camera: { status: 'off', pending: false },
          remoteCameraUrls: new Map(),
        },
        microphone: {
          muted: false,
          trackAvailable: true,
          announcement: 'confirmed',
        },
        connectedPeers: 0,
      });
      runtime.attempts[0].options.onChange({
        status: 'error',
        locallyMutedParticipants: new Set(),
        speakingParticipants: new Set(),
        participants: [],
        video: {
          screen: { status: 'off', pending: false },
          remoteScreenUrls: new Map(),
          camera: { status: 'off', pending: false },
          remoteCameraUrls: new Map(),
        },
        microphone: {
          muted: false,
          trackAvailable: false,
          announcement: 'idle',
        },
        connectedPeers: 0,
        error: 'Perdiste acceso para hablar. Volvé a intentarlo.',
      });
    });
    expect(text(root.container, 'Perdiste acceso para hablar. Volvé a intentarlo.')).toBe(
      true,
    );
    await press('Unirme a voz');
    expect(runtime.attempts).toHaveLength(2);
  });

  it('closes on background and requires a new join after returning', async () => {
    await mount();
    await press('Unirme a voz');
    await act(async () => {
      runtime.background?.('background');
    });
    expect(runtime.attempts[0].close).toHaveBeenCalledOnce();
    await act(async () => {
      runtime.background?.('active');
    });
    expect(runtime.attempts).toHaveLength(1);
    expect(
      text(root.container, 'La app pasó a segundo plano. Volvé a unirte para hablar.'),
    ).toBe(true);
    await press('Unirme a voz');
    expect(runtime.attempts).toHaveLength(2);
  });

  it('closes when another route covers the screen', async () => {
    await mount();
    await press('Unirme a voz');
    await act(async () => {
      runtime.blur?.();
    });
    expect(runtime.attempts[0].close).toHaveBeenCalledOnce();
    await act(async () => {
      runtime.background?.('active');
    });
    await press('Unirme a voz');
    expect(runtime.attempts).toHaveLength(1);
  });

  it('stops the current room before navigating back', async () => {
    const back = vi.fn();
    await mount('voice-1', back);
    await press('Unirme a voz');
    await press('Volver al servidor');
    expect(runtime.attempts[0].close).toHaveBeenCalledOnce();
    expect(back).toHaveBeenCalledOnce();
    expect(runtime.attempts[0].close.mock.invocationCallOrder[0]).toBeLessThan(
      back.mock.invocationCallOrder[0],
    );
  });

  it('disposes the old channel and ignores its late events', async () => {
    await mount();
    await press('Unirme a voz');
    await act(async () => {
      root.render(
        <VoiceChannel
          key="voice-2"
          serverId="server-1"
          channelId="voice-2"
          channelName="Otra sala"
          back={vi.fn()}
        />,
      );
    });
    expect(runtime.attempts[0].close).toHaveBeenCalledOnce();
    expect(runtime.remove).toHaveBeenCalledOnce();
    await press('Unirme a voz');
    expect(runtime.attempts[1].options.channelId).toBe('voice-2');
    await act(async () => {
      runtime.attempts[0].options.onChange({
        status: 'error',
        locallyMutedParticipants: new Set(),
        speakingParticipants: new Set(),
        participants: [],
        video: {
          screen: { status: 'off', pending: false },
          remoteScreenUrls: new Map(),
          camera: { status: 'off', pending: false },
          remoteCameraUrls: new Map(),
        },
        microphone: { muted: false, trackAvailable: true, announcement: 'confirmed' },
        connectedPeers: 0,
        error: 'Old error',
      });
    });
    expect(text(root.container, 'Old error')).toBe(false);
  });
});

it('offers native mute, pending feedback, safe retry, and rejoin with the retained choice', async () => {
  await mount();
  await press('Unirme a voz');
  const attempt = runtime.attempts[0];
  const snapshot: MobileVoiceSnapshot = {
    status: 'joined',
    connectedPeers: 1,
    locallyMutedParticipants: new Set(),
    speakingParticipants: new Set(),
    participants: [{ participant_id: 'peer', user_id: 'other', muted: true }],
    video: {
      screen: { status: 'off', pending: false },
      remoteScreenUrls: new Map(),
      camera: { status: 'off', pending: false },
      remoteCameraUrls: new Map(),
    },
    microphone: { muted: false, trackAvailable: true, announcement: 'confirmed' },
  };
  await act(async () => attempt.options.onChange(snapshot));
  expect(text(root.container, 'Micrófono silenciado')).toBe(true);
  await press('Silenciar micrófono');
  expect(attempt.setMuted).toHaveBeenCalledWith(true);
  await act(async () =>
    attempt.options.onChange({
      ...snapshot,
      video: {
        screen: { status: 'off', pending: false },
        remoteScreenUrls: new Map(),
        camera: { status: 'off', pending: false },
        remoteCameraUrls: new Map(),
      },
      microphone: { muted: true, trackAvailable: true, announcement: 'pending' },
    }),
  );
  const toggle = root.container
    .queryAll(node => node.type === 'Pressable')
    .find(node => text(node, 'Reactivar micrófono'));
  expect(toggle?.props.disabled).toBe(true);
  expect(toggle?.props.accessibilityLabel).toBe('Reactivar micrófono');
  await act(async () =>
    attempt.options.onChange({
      ...snapshot,
      video: {
        screen: { status: 'off', pending: false },
        remoteScreenUrls: new Map(),
        camera: { status: 'off', pending: false },
        remoteCameraUrls: new Map(),
      },
      microphone: {
        muted: true,
        trackAvailable: true,
        announcement: 'error',
        error: 'No pudimos confirmar el aviso.',
      },
    }),
  );
  await press('Reintentar aviso');
  expect(attempt.setMuted).toHaveBeenLastCalledWith(true);
  await press('Reactivar micrófono');
  expect(attempt.setMuted).toHaveBeenLastCalledWith(false);
  await act(async () =>
    attempt.options.onChange({
      ...snapshot,
      status: 'error',
      video: {
        screen: { status: 'off', pending: false },
        remoteScreenUrls: new Map(),
        camera: { status: 'off', pending: false },
        remoteCameraUrls: new Map(),
      },
      microphone: { muted: true, trackAvailable: false, announcement: 'idle' },
    }),
  );
  await press('Unirme a voz');
  expect(runtime.attempts[1].options.initialMuted).toBe(true);
});

it('keeps the Android mute control enabled during pending unmute', async () => {
  await mount();
  await press('Unirme a voz');
  const attempt = runtime.attempts[0];
  await act(async () =>
    attempt.options.onChange({
      status: 'joined',
      connectedPeers: 1,
      locallyMutedParticipants: new Set(),
      speakingParticipants: new Set(),
      participants: [],
      video: {
        screen: { status: 'off', pending: false },
        remoteScreenUrls: new Map(),
        camera: { status: 'off', pending: false },
        remoteCameraUrls: new Map(),
      },
      microphone: { muted: false, trackAvailable: true, announcement: 'pending' },
    }),
  );
  const mute = root.container
    .queryAll(node => node.type === 'Pressable')
    .find(node => text(node, 'Silenciar micrófono'));
  expect(mute?.props.disabled).toBe(false);
  await press('Silenciar micrófono');
  expect(attempt.setMuted).toHaveBeenCalledWith(true);
});

it('offers local mute only for remote native participants and permits unmute', async () => {
  await mount('voice-1', vi.fn());
  await press('Unirme a voz');
  const attempt = runtime.attempts[0];
  const snapshot: MobileVoiceSnapshot = {
    status: 'joined',
    participantId: 'self',
    connectedPeers: 1,
    participants: [
      { participant_id: 'self', user_id: 'me' },
      { participant_id: 'peer', user_id: 'other' },
    ],
    locallyMutedParticipants: new Set(),
    speakingParticipants: new Set(),
    video: {
      screen: { status: 'off', pending: false },
      remoteScreenUrls: new Map(),
      camera: { status: 'off', pending: false },
      remoteCameraUrls: new Map(),
    },
    microphone: { muted: false, trackAvailable: true, announcement: 'confirmed' },
  };
  await act(async () => attempt.options.onChange(snapshot));
  expect(text(root.container, 'Silenciar para mí participante 1')).toBe(false);
  await press('Audio de Participante 2');
  await press('Silenciar para mí');
  expect(attempt.setParticipantMuted).toHaveBeenCalledWith('peer', true);
  await act(async () =>
    attempt.options.onChange({
      ...snapshot,
      locallyMutedParticipants: new Set(['peer']),
    }),
  );
  await press('Volver a oír');
  expect(attempt.setParticipantMuted).toHaveBeenCalledWith('peer', false);
  expect(attempt.setMuted).not.toHaveBeenCalled();
});

it('shows measured speaking activity with visible and accessible feedback, and suppresses muted audio', async () => {
  await mount();
  await press('Unirme a voz');
  const attempt = runtime.attempts[0];
  const snapshot: MobileVoiceSnapshot = {
    status: 'joined',
    participantId: 'self',
    connectedPeers: 1,
    participants: [
      { participant_id: 'self', user_id: 'me' },
      { participant_id: 'peer', user_id: 'other' },
    ],
    locallyMutedParticipants: new Set(),
    speakingParticipants: new Set(['peer']),
    video: {
      screen: { status: 'off', pending: false },
      remoteScreenUrls: new Map(),
      camera: { status: 'off', pending: false },
      remoteCameraUrls: new Map(),
    },
    microphone: { muted: false, trackAvailable: true, announcement: 'confirmed' },
  };
  await act(async () => attempt.options.onChange(snapshot));
  expect(text(root.container, 'Participante 2, Hablando')).toBe(true);
  expect(text(root.container, 'Hablando')).toBe(true);
  expect(text(root.container, 'Participante 1, Hablando')).toBe(false);
  await press('Audio de Participante 2');
  expect(attempt.setParticipantMuted).not.toHaveBeenCalled();
  await act(async () =>
    attempt.options.onChange({
      ...snapshot,
      locallyMutedParticipants: new Set(['peer']),
    }),
  );
  expect(text(root.container, 'Participante 2, Hablando')).toBe(false);
  await act(async () =>
    attempt.options.onChange({
      ...snapshot,
      participants: snapshot.participants.map(p => ({ ...p, muted: true })),
    }),
  );
  expect(text(root.container, 'Hablando')).toBe(false);
  await act(async () =>
    attempt.options.onChange({
      ...snapshot,
      status: 'left',
      speakingParticipants: new Set(),
    }),
  );
  expect(text(root.container, 'Hablando')).toBe(false);
});

it('offers explicit camera controls and silent local/remote video while preserving microphone controls', async () => {
  await mount();
  expect(text(root.container, 'Activar cámara')).toBe(false);
  await press('Unirme a voz');
  const attempt = runtime.attempts[0];
  const snapshot: MobileVoiceSnapshot = {
    status: 'joined',
    participantId: 'self',
    connectedPeers: 1,
    participants: [
      { participant_id: 'self', user_id: 'me' },
      { participant_id: 'peer', user_id: 'other' },
    ],
    locallyMutedParticipants: new Set(['peer']),
    speakingParticipants: new Set(),
    microphone: { muted: true, trackAvailable: true, announcement: 'confirmed' },
    video: {
      screen: { status: 'off', pending: false },
      remoteScreenUrls: new Map(),
      camera: { status: 'off', pending: false },
      remoteCameraUrls: new Map(),
    },
  };
  await act(async () => attempt.options.onChange(snapshot));
  await press('Activar cámara');
  expect(attempt.setCamera).toHaveBeenCalledWith(true);
  expect(attempt.setMuted).not.toHaveBeenCalled();
  await act(async () =>
    attempt.options.onChange({
      ...snapshot,
      video: {
        screen: { status: 'off', pending: false },
        remoteScreenUrls: new Map(),
        camera: { status: 'on', pending: false },
        localCameraUrl: 'local-video-only',
        remoteCameraUrls: new Map([['peer', 'remote-video-only']]),
      },
    }),
  );
  const views = root.container.queryAll(node => node.type === 'RTCView');
  expect(views.map(view => [view.props.streamURL, view.props.mirror])).toEqual([
    ['local-video-only', true],
    ['remote-video-only', false],
  ]);
  await press('Apagar cámara');
  expect(attempt.setCamera).toHaveBeenLastCalledWith(false);
  await act(async () =>
    attempt.options.onChange({
      ...snapshot,
      video: {
        ...snapshot.video,
        error: 'La cámara no está disponible; el audio sigue.',
      },
    }),
  );
  expect(root.container.queryAll(node => node.type === 'RTCView')).toHaveLength(0);
  expect(text(root.container, 'Reactivar micrófono')).toBe(true);
  expect(text(root.container, 'La cámara no está disponible; el audio sigue.')).toBe(
    true,
  );
});

it('allows camera cancellation during permission capture and does not restart after backgrounding', async () => {
  await mount();
  await press('Unirme a voz');
  const attempt = runtime.attempts[0];
  await act(async () =>
    attempt.options.onChange({
      status: 'joined',
      participants: [],
      connectedPeers: 0,
      locallyMutedParticipants: new Set(),
      speakingParticipants: new Set(),
      microphone: { muted: false, trackAvailable: true, announcement: 'confirmed' },
      video: {
        screen: { status: 'off', pending: false },
        remoteScreenUrls: new Map(),
        camera: { status: 'starting', pending: true },
        remoteCameraUrls: new Map(),
      },
    }),
  );
  await press('Cancelar cámara');
  expect(attempt.setCamera).toHaveBeenCalledWith(false);
  await act(async () => runtime.background?.('background'));
  expect(attempt.close).toHaveBeenCalledOnce();
  await act(async () => runtime.background?.('active'));
  expect(attempt.join).toHaveBeenCalledOnce();
  expect(root.container.queryAll(node => node.type === 'RTCView')).toHaveLength(0);
});

it('keeps a visible Android permission dialog in the call and still closes on route departure', async () => {
  await mount();
  await press('Unirme a voz');
  const attempt = runtime.attempts[0];
  attempt.isNativeVisible.mockReturnValue(true);
  await act(async () => runtime.background?.('background'));
  expect(attempt.close).not.toHaveBeenCalled();
  await act(async () => runtime.background?.('active'));
  await act(async () => runtime.blur?.());
  expect(attempt.close).toHaveBeenCalledOnce();
});

it('shows separate unmirrored screen tiles and explicit controls, retaining only an active presentation on background', async () => {
  await mount();
  await press('Unirme a voz');
  const attempt = runtime.attempts[0];
  const snapshot: MobileVoiceSnapshot = {
    status: 'joined',
    participantId: 'self',
    connectedPeers: 1,
    participants: [
      { participant_id: 'self', user_id: 'me' },
      { participant_id: 'peer', user_id: 'other' },
    ],
    locallyMutedParticipants: new Set(),
    speakingParticipants: new Set(),
    microphone: { muted: false, trackAvailable: true, announcement: 'confirmed' },
    video: {
      camera: { status: 'on', pending: false },
      localCameraUrl: 'camera',
      remoteCameraUrls: new Map(),
      screen: { status: 'off', pending: false },
      remoteScreenUrls: new Map([['peer', 'remote-screen']]),
    },
  };
  await act(async () => attempt.options.onChange(snapshot));
  await press('Compartir pantalla');
  expect(attempt.setScreen).toHaveBeenCalledWith(true);
  await act(async () =>
    attempt.options.onChange({
      ...snapshot,
      video: {
        ...snapshot.video,
        screen: { status: 'on', pending: false },
        localScreenUrl: 'local-screen',
      },
    }),
  );
  const videos = root.container.queryAll(node => node.type === 'RTCView');
  expect(videos.map(view => [view.props.streamURL, view.props.mirror])).toEqual([
    ['camera', true],
    ['local-screen', false],
    ['remote-screen', false],
  ]);
  await press('Detener pantalla');
  expect(attempt.setScreen).toHaveBeenLastCalledWith(false);
  expect(attempt.setCamera).not.toHaveBeenCalled();
  attempt.keepsScreenCallAlive.mockReturnValue(true);
  await act(async () => runtime.background?.('background'));
  expect(attempt.close).not.toHaveBeenCalled();
  await act(async () => runtime.blur?.());
  expect(attempt.close).toHaveBeenCalled();
});
