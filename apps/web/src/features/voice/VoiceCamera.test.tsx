import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { VoiceCamera } from './VoiceCamera';
import { CameraButton, ScreenButton } from './VoiceCallControls';
import { VoiceParticipantCard } from './VoiceParticipantCard';
import { initialVoiceState } from './VoiceSession';

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('keeps camera independent of a listener microphone and allows cancelling pending capture', () => {
  const setCamera = vi.fn();
  const state = {
    ...initialVoiceState,
    microphone: {
      ...initialVoiceState.microphone,
      canSpeak: false,
      muted: true,
    },
  };
  const { rerender } = render(
    <CameraButton state={state} setCamera={setCamera} />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Activar cámara' }));
  expect(setCamera).toHaveBeenLastCalledWith(true);
  rerender(
    <CameraButton
      state={{ ...state, camera: { status: 'starting', pending: true } }}
      setCamera={setCamera}
    />,
  );
  const stop = screen.getByRole('button', { name: 'Apagar cámara' });
  expect(stop).not.toBeDisabled();
  fireEvent.click(stop);
  expect(setCamera).toHaveBeenLastCalledWith(false);
});

it('mutes video playback, exposes autoplay recovery and detaches views without stopping call tracks', async () => {
  const stop = vi.fn();
  const stream = { getTracks: () => [{ stop }] } as unknown as MediaStream;
  vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(
    new Error('autoplay'),
  );
  const { unmount } = render(
    <VoiceCamera stream={stream} label="Tu cámara" self />,
  );
  const video = screen.getByLabelText<HTMLVideoElement>('Tu cámara');
  expect(video.srcObject).toBe(stream);
  expect(video.muted).toBe(true);
  expect(video.playsInline).toBe(true);
  fireEvent.click(await screen.findByRole('button', { name: 'Ver video' }));
  await waitFor(() => expect(video.play).toHaveBeenCalledTimes(2));
  unmount();
  expect(video.srcObject).toBeNull();
  expect(stop).not.toHaveBeenCalled();
});

it('removes remote video on off and preserves name, microphone state and audio menu', () => {
  const stream = {} as MediaStream;
  const person = { participant_id: 'peer', user_id: 'user', muted: true };
  const state = {
    ...initialVoiceState,
    status: 'joined' as const,
    participantId: 'self',
    participants: [person],
    remoteCameras: new Map([['peer', stream]]),
  };
  const { rerender } = render(
    <VoiceParticipantCard
      person={person}
      state={state}
      index={0}
      displayName="Ana"
    />,
  );
  expect(screen.getByLabelText<HTMLVideoElement>('Cámara de Ana').muted).toBe(
    true,
  );
  expect(screen.getByLabelText('Micrófono silenciado')).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Opciones de audio de Ana' }),
  ).toBeInTheDocument();
  rerender(
    <VoiceParticipantCard
      person={person}
      state={{ ...state, remoteCameras: new Map() }}
      index={0}
      displayName="Ana"
    />,
  );
  expect(screen.queryByLabelText('Cámara de Ana')).not.toBeInTheDocument();
  expect(screen.getByText('Ana')).toBeInTheDocument();
});

it('allows cancelling a screen picker while keeping the microphone untouched', () => {
  const setScreen = vi.fn();
  const state = {
    ...initialVoiceState,
    screen: { status: 'starting' as const, pending: true },
  };
  const { rerender } = render(
    <ScreenButton state={state} setScreen={setScreen} />,
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Cancelar compartir pantalla' }),
  );
  expect(setScreen).toHaveBeenCalledWith(false);
  rerender(
    <ScreenButton
      state={{ ...state, screen: { status: 'off', pending: true } }}
      setScreen={setScreen}
    />,
  );
  expect(
    screen.getByRole('button', { name: 'Compartir pantalla' }),
  ).toBeDisabled();
});

it('marks local screen views for unmirrored full-image rendering and keeps them silent', () => {
  const stream = {} as MediaStream;
  const { unmount } = render(
    <VoiceCamera stream={stream} label="Tu pantalla" self kind="screen" />,
  );
  const video = screen.getByLabelText<HTMLVideoElement>('Tu pantalla');
  expect(video.muted).toBe(true);
  expect(video.parentElement).toHaveAttribute('data-kind', 'screen');
  unmount();
  expect(video.srcObject).toBeNull();
});
