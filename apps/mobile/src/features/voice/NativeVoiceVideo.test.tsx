import { act } from 'react';
import { createRoot, type Root } from 'test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { NativeVoiceVideo } from './NativeVoiceVideo';

// requireNativeComponent exposes this host name on the physical Android runtime.
// A function mock would conceal React.lazy's rejection of a host-string default.
vi.mock('react-native-webrtc', () => ({ RTCView: 'RTCVideoView' }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const roots: Root[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
});

it.each([
  { own: true, kind: 'camera' as const, mirror: true, label: 'Tu cámara' },
  { own: false, kind: 'screen' as const, mirror: false, label: 'Pantalla de Ana' },
])('renders a native host view for $kind without crashing', async example => {
  const root = createRoot({ textComponentTypes: ['Text'] });
  roots.push(root);
  await act(async () =>
    root.render(
      <NativeVoiceVideo
        url="video-only-test-stream"
        own={example.own}
        kind={example.kind}
        label="Ana"
      />,
    ),
  );
  const views = root.container.queryAll(node => node.type === 'RTCVideoView');
  expect(views).toHaveLength(1);
  expect(views[0].props).toMatchObject({
    streamURL: 'video-only-test-stream',
    mirror: example.mirror,
    objectFit: 'contain',
    accessibilityLabel: example.label,
  });
});
