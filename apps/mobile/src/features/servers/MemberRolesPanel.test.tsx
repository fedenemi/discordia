import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '@discordia/shared';
import { MemberRolesPanel } from './MemberRolesPanel';
import {
  memberRolesPanelContract,
  type MemberRolesPanelView,
} from '../../../../../scripts/memberRolesPanel.contract';
import {
  panelFixture,
  firstMember,
  serverId,
  session,
  type PanelFixture,
} from '../../../../../scripts/memberRolesPanel.fixtures';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('react-native', () => {
  function host(name: string) {
    return function Host({
      children,
      ...props
    }: PropsWithChildren<Record<string, unknown>>) {
      return createElement(name, props, children);
    };
  }
  return {
    ActivityIndicator: host('ActivityIndicator'),
    Pressable: host('Pressable'),
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    View: host('View'),
    Modal: host('Modal'),
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    Platform: { OS: 'android' },
    AccessibilityInfo: {
      announceForAccessibility: vi.fn(),
      setAccessibilityFocus: vi.fn(),
    },
    BackHandler: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
    StyleSheet: { create: (styles: unknown) => styles },
  };
});
const roots: Root[] = [];
const texts = (root: TestInstance) => root.queryAll(node => node.type === 'Text');
function text(root: TestInstance): string {
  return root.children
    .map(child => (typeof child === 'string' ? child : text(child)))
    .join(' ');
}
function target(root: TestInstance, role: string, pattern: RegExp) {
  const found = root
    .queryAll(node => node.type === 'Pressable')
    .find(
      node =>
        node.props.accessibilityRole === role &&
        pattern.test(String(node.props.accessibilityLabel ?? text(node))),
    );
  if (!found) throw new Error(`Accessible ${role} missing: ${pattern}`);
  return found;
}
const disabled = (node: TestInstance) =>
  Boolean(node.props.disabled || node.props.accessibilityState?.disabled);
async function press(node: TestInstance) {
  await act(async () => {
    if (!disabled(node)) node.props.onPress();
  });
}
async function show(
  fixture: PanelFixture,
  scopeId = serverId,
): Promise<MemberRolesPanelView> {
  const view = createRoot({ textComponentTypes: ['Text'] });
  roots.push(view);
  await act(async () =>
    view.render(<MemberRolesPanel {...fixture} serverId={scopeId} />),
  );
  const root = view.container;
  const button = (label: string) => target(root, 'button', new RegExp(`^${label}$`));
  const member = (id: string) => target(root, 'radio', new RegExp(id));
  const role = (position: number) =>
    target(root, 'radio', new RegExp(`posición ${position}(?:\\D|$)`, 'i'));
  return {
    text: () => text(root),
    group: label => {
      const group = root
        .queryAll(node => node.type === 'View')
        .find(node => node.props.accessibilityLabel === label);
      if (!group) throw new Error(`Named group missing: ${label}`);
      return text(group);
    },
    statuses: () =>
      texts(root)
        .filter(
          node =>
            node.props.accessibilityLiveRegion === 'polite' &&
            node.props.accessibilityRole !== 'alert',
        )
        .map(text)
        .join('\n'),
    errors: () =>
      texts(root)
        .filter(node => node.props.accessibilityRole === 'alert')
        .map(text)
        .join('\n'),
    chooseMember: id => press(member(id)),
    chooseRole: position => press(role(position)),
    press: label => press(button(label)),
    pressTwice: async label => {
      const callback = button(label).props.onPress;
      await act(async () => {
        callback();
        callback();
      });
    },
    disabled: label => disabled(button(label)),
    memberDisabled: id => disabled(member(id)),
    roleDisabled: position => disabled(role(position)),
    back: async () => {
      const modal = root.queryAll(node => node.type === 'Modal')[0];
      if (!modal?.props.onRequestClose)
        throw new Error('Native modal back handler missing');
      await act(async () => modal.props.onRequestClose());
    },
    update: async (next, nextId) => {
      await act(async () =>
        view.render(<MemberRolesPanel {...next} serverId={nextId} />),
      );
    },
    unmount: async () => {
      await act(async () => view.unmount());
      roots.splice(roots.indexOf(view), 1);
    },
  };
}
beforeEach(() => setActiveSession(session));
afterEach(async () => {
  await act(async () => {
    roots.splice(0).forEach(view => view.unmount());
    clearActiveSession();
  });
});
memberRolesPanelContract('Android', show);

describe('DIS-184 native accessibility and back', () => {
  it('uses a native modal, scrollable content, scalable text and 48-point touch targets', async () => {
    const view = await show(panelFixture());
    const root = roots[0].container;
    expect(root.queryAll(node => node.type === 'Modal')).toHaveLength(1);
    expect(root.queryAll(node => node.type === 'ScrollView').length).toBeGreaterThan(0);
    expect(texts(root).every(node => node.props.allowFontScaling !== false)).toBe(true);
    for (const node of root.queryAll(node => node.type === 'Pressable')) {
      const style =
        typeof node.props.style === 'function'
          ? node.props.style({ pressed: false })
          : node.props.style;
      expect(
        Object.assign({}, ...[style].flat(Infinity).filter(Boolean)).minHeight,
      ).toBeGreaterThanOrEqual(48);
      expect(node.props.accessibilityState).toBeDefined();
    }
    await view.chooseMember(firstMember.membershipId);
    expect(
      target(root, 'radio', new RegExp(firstMember.membershipId)).props
        .accessibilityState,
    ).toMatchObject({ checked: true });
  });

  it('handles native back as close when no mutation is pending', async () => {
    const fixture = panelFixture();
    const view = await show(fixture);
    await view.back();
    expect(fixture.onClose).toHaveBeenCalledTimes(1);
  });
});
