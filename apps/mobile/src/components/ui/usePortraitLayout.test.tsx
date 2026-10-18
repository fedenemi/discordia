import { act, createElement } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';
import { usePortraitLayout } from './usePortraitLayout';

const device = vi.hoisted(() => ({
  screen: { width: 390, height: 844 },
  change: undefined as undefined | (() => void),
  remove: vi.fn(),
}));
vi.mock('react-native', () => ({
  Dimensions: {
    get: () => device.screen,
    addEventListener: (_event: string, change: () => void) => {
      device.change = change;
      return { remove: device.remove };
    },
  },
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function Orientation() {
  return createElement('Text', {}, usePortraitLayout() ? 'portrait' : 'landscape');
}

it('keeps portrait navigation during keyboard resize, follows physical rotation, and removes its listener', async () => {
  const view = createRoot({ textComponentTypes: ['Text'] });
  await act(async () => view.render(createElement(Orientation)));
  expect(view.container.queryAll(node => node.type === 'Text')[0].children).toEqual([
    'portrait',
  ]);
  // A keyboard event may change the window while physical screen size is fixed.
  await act(async () => device.change?.());
  expect(view.container.queryAll(node => node.type === 'Text')[0].children).toEqual([
    'portrait',
  ]);
  await act(async () => {
    device.screen = { width: 844, height: 390 };
    device.change?.();
  });
  expect(view.container.queryAll(node => node.type === 'Text')[0].children).toEqual([
    'landscape',
  ]);
  await act(async () => view.unmount());
  expect(device.remove).toHaveBeenCalledOnce();
});
