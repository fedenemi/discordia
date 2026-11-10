import { act } from 'react';
import { createRoot, type Root } from 'test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import type { ServerDetail } from '@discordia/shared';
import { NotificationMutes } from './NotificationMutes';
const state = vi.hoisted(() => ({
  available: true,
  pending: false,
  error: '',
  setMuted: vi.fn(),
  setPreference: vi.fn(),
  preferencesAvailable: true,
  alertState: {
    preferences: { server: 'mentions', channels: { text: 'all' } },
    serverMuted: true,
    mutedChannelIds: [] as string[],
  },
}));
vi.mock('@discordia/shared', () => ({ useNotificationMutes: () => state }));
vi.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  Switch: 'Switch',
  Pressable: 'Pressable',
}));
const server: ServerDetail = {
  id: 'server',
  name: 'Test server',
  ownerMembershipId: 'member',
  orderVersion: '1',
  categories: [],
  channels: [{ id: 'text', name: 'general', kind: 'text', position: 0, version: 1 }],
};
let view: Root | undefined;
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(async () => {
  await act(async () => view?.unmount());
  state.setMuted.mockClear();
});
it('binds accessible native switches to server and channel preferences', async () => {
  await act(async () => {
    view = createRoot({ textComponentTypes: ['Text'] });
    view.render(<NotificationMutes server={server} />);
  });
  await act(async () =>
    view!.container
      .queryAll(node => node.props.accessibilityRole === 'button')[0]
      .props.onPress(),
  );
  const toggle = view!.container.queryAll(
    node => node.props.accessibilityLabel === 'Silenciar servidor',
  )[0];
  expect(toggle.props.value).toBe(true);
  await act(async () => toggle.props.onValueChange(false));
  expect(state.setMuted).toHaveBeenCalledWith(undefined, false);
  await act(async () =>
    view!.container
      .queryAll(node => node.props.accessibilityLabel === 'Silenciar canal general')[0]
      .props.onValueChange(true),
  );
  expect(state.setMuted).toHaveBeenCalledWith('text', true);
});

it('offers accessible selected radio choices and channel inheritance', async () => {
  await act(async () => {
    view = createRoot({ textComponentTypes: ['Text'] });
    view.render(<NotificationMutes server={server} />);
  });
  await act(async () =>
    view!.container
      .queryAll(node => node.props.accessibilityRole === 'button')[0]
      .props.onPress(),
  );
  const radios = view!.container.queryAll(
    node => node.props.accessibilityRole === 'radio',
  );
  expect(radios).toHaveLength(7);
  const onlyMentions = radios.find(
    node => node.props.accessibilityLabel === 'Avisos del servidor: Solo menciones',
  )!;
  expect(onlyMentions.props.accessibilityState.checked).toBe(true);
  const inherit = radios.find(
    node =>
      node.props.accessibilityLabel ===
      'Avisos del canal general: Usar opción del servidor',
  )!;
  await act(async () => inherit.props.onPress());
  expect(state.setPreference).toHaveBeenCalledWith('text', null);
});
