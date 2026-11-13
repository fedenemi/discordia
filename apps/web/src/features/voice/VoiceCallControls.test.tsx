import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MicrophoneButton, MicrophoneFeedback } from './VoiceCallControls';
import type { VoiceRoomSnapshot } from './voiceRoom';

afterEach(cleanup);
it('disables speech for a listener and explains the role restriction', () => {
  const state: VoiceRoomSnapshot = {
    status: 'joined',
    participants: [],
    connectedPeers: 0,
    locallyMutedParticipants: new Set(),
    remoteStreams: new Map(),
    microphone: {
      muted: true,
      canSpeak: false,
      trackAvailable: false,
      announcement: 'confirmed',
    },
  };
  const setMuted = vi.fn();
  render(
    <>
      <MicrophoneButton state={state} setMuted={setMuted} />
      <MicrophoneFeedback state={state} setMuted={setMuted} />
    </>,
  );
  expect(
    screen.getByRole('button', { name: 'Reactivar micrófono' }),
  ).toBeDisabled();
  expect(screen.getByRole('status')).toHaveTextContent('Solo escucha');
  expect(setMuted).not.toHaveBeenCalled();
});

it('offers announcement retry to a deafened listener without allowing microphone capture', () => {
  const state: VoiceRoomSnapshot = {
    status: 'joined',
    participants: [],
    connectedPeers: 0,
    locallyMutedParticipants: new Set(),
    remoteStreams: new Map(),
    microphone: {
      muted: true,
      deafened: true,
      canSpeak: false,
      trackAvailable: false,
      announcement: 'error',
      error: 'Aviso sin confirmar',
    },
  };
  const setMuted = vi.fn();
  render(
    <>
      <MicrophoneButton state={state} setMuted={setMuted} />
      <MicrophoneFeedback state={state} setMuted={setMuted} />
    </>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('Aviso sin confirmar');
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar aviso' }));
  expect(setMuted).toHaveBeenCalledWith(true);
  expect(
    screen.getByRole('button', { name: 'Reactivar micrófono' }),
  ).toBeDisabled();
});
