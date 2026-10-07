import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VoiceChannel } from './VoiceChannel';
import type { VoiceRoomSnapshot } from './voiceRoom';

const runtime = vi.hoisted(() => ({
  attempts: [] as {
    join: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    options: { onChange: (state: VoiceRoomSnapshot) => void };
  }[],
}));

vi.mock('./voiceRoom', () => ({
  WebVoiceRoom: class {
    join = vi.fn(async () => undefined);
    close = vi.fn();
    constructor(
      readonly options: (typeof runtime.attempts)[number]['options'],
    ) {
      runtime.attempts.push(this);
    }
  },
}));
vi.mock('../../core/config', () => ({
  loadWebConfig: () => ({ apiBaseUrl: 'https://gateway.example.test' }),
}));

afterEach(() => {
  cleanup();
  runtime.attempts.length = 0;
});

function show() {
  render(
    <VoiceChannel
      serverId="server-1"
      channelId="voice-1"
      serverName="Comunidad"
      channelName="Sala"
      refreshSession={vi.fn().mockResolvedValue(undefined)}
      back={vi.fn()}
    />,
  );
}

describe('Web voice permission recovery', () => {
  it('shows an accessible permission denial and retries with a fresh room', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Unirme a voz' }));
    act(() => {
      runtime.attempts[0].options.onChange({
        status: 'error',
        participants: [],
        remoteStreams: new Map(),
        connectedPeers: 0,
        error: 'No tenés permiso para hablar en este canal.',
      });
    });

    expect(screen.getByRole('alert')).toHaveTextContent(
      'No tenés permiso para hablar en este canal.',
    );
    expect(screen.getByRole('alert')).not.toHaveTextContent('mute');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar voz' }));
    expect(runtime.attempts).toHaveLength(2);
    expect(runtime.attempts[0].close).toHaveBeenCalledOnce();
    expect(runtime.attempts[1].join).toHaveBeenCalledOnce();
  });

  it('offers the same fresh retry after active access is revoked', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Unirme a voz' }));
    act(() => {
      runtime.attempts[0].options.onChange({
        status: 'joined',
        participants: [],
        remoteStreams: new Map(),
        connectedPeers: 0,
      });
      runtime.attempts[0].options.onChange({
        status: 'error',
        participants: [],
        remoteStreams: new Map(),
        connectedPeers: 0,
        error: 'Perdiste acceso para hablar. Volvé a intentarlo.',
      });
    });

    expect(screen.getByRole('alert')).toHaveTextContent('Perdiste acceso');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar voz' }));
    expect(runtime.attempts).toHaveLength(2);
  });
});
