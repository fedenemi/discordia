import { act } from 'react';
import { createRoot, type Root } from 'test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { MobilePushSettings } from './MobilePushSettings';

const state = vi.hoisted(() => ({
  configured: true,
  adapter: { id: 'push-adapter' },
  hook: vi.fn(),
  model: {
    status: 'ready',
    enabled: true,
    pending: false,
    error: '',
    setEnabled: vi.fn(),
    retry: vi.fn(),
  },
}));
vi.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  Switch: 'Switch',
  Pressable: 'Pressable',
}));
vi.mock('../../core/mobilePushDevice', () => ({
  mobilePushConfigured: () => state.configured,
  mobilePushAdapter: () => state.adapter,
}));
vi.mock('@discordia/shared', () => ({
  usePushSettings: (adapter: unknown) => {
    state.hook(adapter);
    return adapter ? state.model : { ...state.model, status: 'hidden' };
  },
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let view: Root | undefined;

async function mount() {
  await act(async () => {
    view = createRoot({ textComponentTypes: ['Text'] });
    view.render(<MobilePushSettings />);
  });
  return view!;
}
const byLabel = (root: Root, label: string) =>
  root.container.queryAll(node => node.props.accessibilityLabel === label)[0];

afterEach(async () => {
  await act(async () => view?.unmount());
  state.configured = true;
  Object.assign(state.model, { status: 'ready', pending: false, error: '' });
  vi.clearAllMocks();
});

it('renders nothing without Firebase configuration', async () => {
  state.configured = false;
  const root = await mount();
  expect(state.hook).toHaveBeenCalledWith(undefined);
  expect(byLabel(root, 'Notificaciones push')).toBeUndefined();
});

it('binds the account switch to Shared state', async () => {
  const root = await mount();
  expect(state.hook).toHaveBeenCalledWith(state.adapter);
  const toggle = byLabel(root, 'Notificaciones push');
  expect(toggle.props.value).toBe(true);
  await act(async () => toggle.props.onValueChange(false));
  expect(state.model.setEnabled).toHaveBeenCalledWith(false);
});

it('shows pending, error and retry states', async () => {
  Object.assign(state.model, { pending: true, error: 'No pudimos guardar' });
  let root = await mount();
  expect(byLabel(root, 'Notificaciones push').props.disabled).toBe(true);
  expect(
    root.container.queryAll(node => node.props.accessibilityRole === 'alert'),
  ).toHaveLength(1);
  await act(async () => view?.unmount());

  Object.assign(state.model, { status: 'error', pending: false });
  root = await mount();
  await act(async () => byLabel(root, 'Reintentar').props.onPress());
  expect(state.model.retry).toHaveBeenCalledOnce();
});
