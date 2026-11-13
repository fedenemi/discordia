import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PrivateVideo, PrivateVideoContext } from './PrivateVideo';
import type { VoiceVideo } from '../voice/VoiceVideo';
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it('keeps camera and screen controls independent and exposes permission errors', () => {
  const video = {
    snapshot: {
      camera: { status: 'off', pending: false },
      screen: { status: 'on', pending: false },
      remoteCameras: new Map(),
      remoteScreens: new Map(),
      screenError: 'Consentimiento cancelado',
    },
    setCamera: vi.fn(),
    setScreen: vi.fn(),
  };
  render(
    <PrivateVideoContext.Provider
      value={{ video: video as unknown as VoiceVideo }}
    >
      <PrivateVideo name="QA" />
    </PrivateVideoContext.Provider>,
  );
  fireEvent.click(screen.getByText('Encender cámara'));
  expect(video.setCamera).toHaveBeenCalledWith(true);
  expect(video.setScreen).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Detener pantalla'));
  expect(video.setScreen).toHaveBeenCalledWith(false);
  expect(screen.getByRole('alert').textContent).toBe(
    'Consentimiento cancelado',
  );
});

function renderStreams() {
  const stream = {} as MediaStream;
  const video = {
    snapshot: {
      camera: { status: 'on' },
      screen: { status: 'on' },
      localCamera: stream,
      localScreen: stream,
      remoteCameras: new Map([['peer', stream]]),
      remoteScreens: new Map([['peer', stream]]),
    },
  };
  return render(
    <PrivateVideoContext.Provider
      value={{ video: video as unknown as VoiceVideo }}
    >
      <PrivateVideo name="QA" />
    </PrivateVideoContext.Provider>,
  );
}
it('shows live camera and screen without recorded-video controls or timeline', async () => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  const { container } = renderStreams();
  const videos = container.querySelectorAll('video');
  expect(videos).toHaveLength(4);
  videos.forEach((video) => {
    expect(video.controls).toBe(false);
    expect(video.autoplay).toBe(true);
    expect(video.muted).toBe(true);
  });
  await waitFor(() => expect(screen.queryByText('Mostrar video')).toBeNull());
});
it('offers an explicit play action only when autoplay was rejected', async () => {
  const play = vi
    .spyOn(HTMLMediaElement.prototype, 'play')
    .mockRejectedValue(new Error('autoplay blocked'));
  const { container } = renderStreams();
  const button = await screen.findByRole('button', {
    name: 'Reproducir video: Tu cámara',
  });
  play.mockResolvedValue();
  fireEvent.click(button);
  expect(play).toHaveBeenCalledTimes(5);
  fireEvent.playing(container.querySelector('video')!);
  expect(
    screen.queryByRole('button', { name: 'Reproducir video: Tu cámara' }),
  ).toBeNull();
  expect(container.querySelector('video')!.controls).toBe(false);
});

it('focuses one source, returns to the mosaic, and recovers when that source ends', async () => {
  const stream = {} as MediaStream;
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  const changed = vi.fn();
  const video = {
    snapshot: {
      camera: { status: 'on' },
      screen: { status: 'on' },
      localCamera: stream,
      localScreen: stream,
      remoteCameras: new Map(),
      remoteScreens: new Map(),
    },
  } as unknown as VoiceVideo;
  const view = (focus: string | null) => (
    <PrivateVideoContext.Provider value={{ video }}>
      <PrivateVideo name="QA" expanded focus={focus} onFocus={changed} />
    </PrivateVideoContext.Provider>
  );
  const { rerender, container } = render(view(null));
  fireEvent.click(screen.getByRole('button', { name: 'Ampliar Tu pantalla' }));
  expect(changed).toHaveBeenLastCalledWith('local-screen');
  rerender(view('local-screen'));
  expect(
    container.querySelector('figure[hidden] video')?.getAttribute('aria-label'),
  ).toBe('Tu cámara');
  fireEvent.click(screen.getByText('Ver todas'));
  expect(changed).toHaveBeenLastCalledWith(null);
  Object.assign(video.snapshot, { localScreen: undefined });
  rerender(view('local-screen'));
  await waitFor(() => expect(changed).toHaveBeenLastCalledWith(null));
  expect(container.querySelectorAll('figure[hidden]')).toHaveLength(0);
});
