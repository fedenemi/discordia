import { act, createElement } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';
import { MobilePrivateVideo, MobilePrivateVideoContext } from './PrivateVideo';
import type { MobileVoiceVideo } from '../voice/MobileVoiceVideo';
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock(
  'react-native',
  async () => (await import('../../../tests/nativePresentation')).nativePresentation,
);
vi.mock('../voice/NativeVoiceVideo', () => ({
  NativeVoiceVideo: (props: object) => createElement('NativeVideo', props),
}));
vi.mock('../servers/ServerControls', () => ({
  ServerButton: (props: object) => createElement('ServerButton', props),
}));
it('focuses a native source without changing capture and returns to mosaic when it ends', async () => {
  const changed = vi.fn();
  const snapshot = {
    camera: { status: 'on', pending: false },
    screen: { status: 'on', pending: false },
    localCameraUrl: 'camera',
    localScreenUrl: 'screen' as string | undefined,
    remoteCameraUrls: new Map(),
    remoteScreenUrls: new Map(),
  };
  const video = { snapshot, setCamera: vi.fn(), setScreen: vi.fn() };
  const root = createRoot({ textComponentTypes: ['Text'] });
  const render = (focus: string | null) =>
    root.render(
      <MobilePrivateVideoContext.Provider
        value={{ video: video as unknown as MobileVoiceVideo }}>
        <MobilePrivateVideo name="QA" expanded focus={focus} onFocus={changed} />
      </MobilePrivateVideoContext.Provider>,
    );
  await act(async () => render(null));
  const button = (title: string) =>
    root.container.queryAll(n => n.type === 'ServerButton' && n.props.title === title)[0];
  await act(async () => button('Ampliar Tu pantalla').props.onPress());
  expect(changed).toHaveBeenLastCalledWith('local-screen');
  await act(async () => render('local-screen'));
  expect(root.container.queryAll(n => n.type === 'NativeVideo')).toHaveLength(1);
  expect(root.container.queryAll(n => n.type === 'NativeVideo')[0].props.url).toBe(
    'screen',
  );
  await act(async () => button('Ver todas').props.onPress());
  expect(changed).toHaveBeenLastCalledWith(null);
  snapshot.localScreenUrl = undefined;
  await act(async () => render('local-screen'));
  expect(changed).toHaveBeenLastCalledWith(null);
  expect(video.setCamera).not.toHaveBeenCalled();
  expect(video.setScreen).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});
