import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession, ModerationError } from '@discordia/shared';
import {
  adapterFixture,
  page,
  serverId,
  session,
} from '../../../../../packages/shared/src/moderation/testFixtures';
import { ModerationPanel } from './ModerationPanel';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('../../core/config', () => ({
  loadMobileConfig: () => ({ apiBaseUrl: 'https://gateway.test' }),
}));
vi.mock('react-native', () => {
  const host = (name: string) =>
    function MockHost({
      children,
      ...props
    }: PropsWithChildren<Record<string, unknown>>) {
      return createElement(name, props, children);
    };
  return {
    Modal: ({ visible, children }: PropsWithChildren<{ visible: boolean }>) =>
      visible ? createElement('Modal', {}, children) : null,
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    Pressable: host('Pressable'),
    View: host('View'),
    ActivityIndicator: host('ActivityIndicator'),
    StyleSheet: { create: (styles: unknown) => styles },
  };
});
const roots: Root[] = [];
const refresh = vi.fn();
const texts = (root: TestInstance) => root.queryAll(node => node.type === 'Text');
function button(root: TestInstance, label: string) {
  const found = root
    .queryAll(node => node.type === 'Pressable')
    .find(
      node =>
        node.props.accessibilityLabel === label ||
        texts(node).some(text => text.children.join('') === label),
    );
  if (!found) throw new Error(`Button missing: ${label}`);
  return found;
}
async function press(root: TestInstance, label: string) {
  await act(async () => {
    const target = button(root, label);
    if (!target.props.disabled) target.props.onPress();
  });
}
async function show(adapter = adapterFixture(), enabled = true) {
  const view = createRoot({ textComponentTypes: ['Text'] });
  roots.push(view);
  await act(async () =>
    view.render(
      <ModerationPanel
        serverId={serverId}
        adapter={adapter}
        enabled={enabled}
        refreshNavigation={refresh}
      />,
    ),
  );
  return { root: view.container, adapter };
}
beforeEach(() => {
  setActiveSession(session);
  refresh.mockReset();
});
afterEach(async () => {
  await act(async () => {
    roots.splice(0).forEach(root => root.unmount());
    clearActiveSession();
  });
});

describe('Android moderation panel with shared state', () => {
  it('hides the moderation entry without capability', async () => {
    const { root, adapter } = await show(adapterFixture(), false);
    expect(root.queryAll(node => node.type === 'Pressable')).toHaveLength(0);
    expect(adapter.list).not.toHaveBeenCalled();
  });
  it('shows named targets and cancels without issuing a ban', async () => {
    const { root, adapter } = await show();
    await press(root, 'Moderación');
    await press(root, 'Banear a Alex');
    expect(
      texts(root).some(node =>
        node.children.join('').includes('no podrá volver con invitaciones'),
      ),
    ).toBe(true);
    await press(root, 'Cancelar');
    expect(adapter.ban).not.toHaveBeenCalled();
    expect(button(root, 'Banear a Alex')).toBeTruthy();
  });
  it('confirms a ban, refreshes navigation and removes the target', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.list)
      .mockResolvedValueOnce(page)
      .mockResolvedValue({ ...page, members: [] });
    const { root } = await show(adapter);
    await press(root, 'Moderación');
    await press(root, 'Banear a Alex');
    const input = root.queryAll(node => node.type === 'TextInput')[0];
    await act(async () => input.props.onChangeText('  reason  '));
    await press(root, 'Banear miembro');
    expect(vi.mocked(adapter.ban).mock.calls[0][1].reason).toBe('reason');
    expect(
      texts(root).some(node =>
        node.children.join('').includes('El miembro está baneado'),
      ),
    ).toBe(true);
    expect(refresh).toHaveBeenCalled();
  });
  it('shows safe hierarchy errors and retains cancellation', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.ban).mockRejectedValue(new ModerationError('forbidden'));
    const { root } = await show(adapter);
    await press(root, 'Moderación');
    await press(root, 'Banear a Alex');
    await press(root, 'Banear miembro');
    expect(
      texts(root).some(node => node.children.join('').includes('jerarquía del miembro')),
    ).toBe(true);
    expect(button(root, 'Cancelar')).toBeTruthy();
  });
  it('keeps an uncertain command frozen across both modal closes', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.ban).mockRejectedValue(new ModerationError('uncertain'));
    const { root } = await show(adapter);
    await press(root, 'Moderación');
    await press(root, 'Banear a Alex');
    await press(root, 'Banear miembro');
    await press(root, 'Cerrar y resolver después');
    await press(root, 'Moderación');
    expect(button(root, 'Reintentar la misma acción')).toBeTruthy();
    expect(root.queryAll(node => node.type === 'TextInput')[0].props.editable).toBe(
      false,
    );
    expect(adapter.ban).toHaveBeenCalledTimes(1);
  });
  it('disables selection when a profile name is missing', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.names).mockResolvedValue(new Map());
    const { root } = await show(adapter);
    await press(root, 'Moderación');
    expect(button(root, 'Banear').props.disabled).toBe(true);
    expect(button(root, 'Reintentar nombres')).toBeTruthy();
  });
});
