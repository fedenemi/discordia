import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceChannel } from './VoiceChannel';
import type { MobileVoiceSnapshot } from './mobileVoiceRoom';

const runtime = vi.hoisted(() => ({
  attempts: [] as {
    join: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    options: {
      serverId: string;
      channelId: string;
      onChange: (state: MobileVoiceSnapshot) => void;
    };
  }[],
  background: undefined as ((state: string) => void) | undefined,
  blur: undefined as (() => void) | undefined,
  remove: vi.fn(),
}));

vi.mock('./mobileVoiceRoom', () => ({
  MobileVoiceRoom: class {
    join = vi.fn(async () => {
      this.options.onChange({
        status: 'connecting',
        participants: [],
        connectedPeers: 0,
      });
    });
    close = vi.fn((error?: string) => {
      this.options.onChange({
        status: 'idle',
        participants: [],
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
        runtime.blur = cleanup;
        return cleanup;
      }, [callback]),
  };
});
vi.mock('react-native', () => {
  function host(name: string) {
    return function Host({
      children,
      ...props
    }: PropsWithChildren<Record<string, unknown>>) {
      return createElement(name, props, children);
    };
  }
  return {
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
  return instance
    .queryAll(node => node.type === 'Text')
    .some(node => node.children.join('') === value);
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
      .find(node => text(node, label));
    if (!button) throw new Error(`Missing button: ${label}`);
    const action = button.props.onPress as () => void;
    action();
  });
}
async function mount(channelId = 'voice-1', back = vi.fn()) {
  await act(async () => {
    root = createRoot({ textComponentTypes: ['Text'] });
    root.render(
      <VoiceChannel
        key={channelId}
        serverId="server-1"
        channelId={channelId}
        channelName="Sala"
        back={back}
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
  it('requires explicit join and blocks another join while admission is pending', async () => {
    await mount();
    expect(runtime.attempts).toHaveLength(0);
    await press('Unirme a voz');
    expect(runtime.attempts[0].join).toHaveBeenCalledOnce();
    const button = root.container
      .queryAll(node => node.type === 'Pressable')
      .find(node => text(node, 'Conectando…'));
    expect(button?.props.disabled).toBe(true);
    expect(text(root.container, 'Esperando autorización de la sala…')).toBe(true);
  });

  it('renders admission and audio connections as different states', async () => {
    await mount();
    await press('Unirme a voz');
    await act(async () => {
      runtime.attempts[0].options.onChange({
        status: 'joined',
        participants: [{ participant_id: 'peer-1', user_id: 'user-1' }],
        connectedPeers: 0,
      });
    });
    expect(text(root.container, 'Participantes: 1')).toBe(true);
    expect(text(root.container, 'Conexiones de audio: 0')).toBe(true);
    expect(text(root.container, 'Unirme a voz')).toBe(false);
  });

  it('shows permission denial without claiming a mute and retries with a fresh room', async () => {
    await mount();
    await press('Unirme a voz');
    await act(async () => {
      runtime.attempts[0].options.onChange({
        status: 'error',
        participants: [],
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
        participants: [],
        connectedPeers: 0,
      });
      runtime.attempts[0].options.onChange({
        status: 'error',
        participants: [],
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
        participants: [],
        connectedPeers: 0,
        error: 'Old error',
      });
    });
    expect(text(root.container, 'Old error')).toBe(false);
  });
});
