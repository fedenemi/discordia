import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '@discordia/shared';
import {
  ownershipTransferPanelContract,
  type OwnershipTransferPanelView,
} from '../../../../../scripts/ownershipTransferPanel.contract';
import {
  ownerSession,
  ownershipPanelFixture,
  serverId,
  type OwnershipPanelFixture,
} from '../../../../../scripts/ownershipTransferPanel.fixtures';
import { OwnershipTransferPanel } from './OwnershipTransferPanel';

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
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    Modal: host('Modal'),
    Platform: { OS: 'android' },
    Pressable: host('Pressable'),
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    View: host('View'),
    AccessibilityInfo: { setAccessibilityFocus: vi.fn() },
    findNodeHandle: () => 211,
    StyleSheet: { create: (styles: unknown) => styles },
  };
});

const roots: Root[] = [];
function text(node: TestInstance): string {
  return node.children
    .map(child => (typeof child === 'string' ? child : text(child)))
    .join(' ');
}
function target(root: TestInstance, role: string, label: string | RegExp) {
  const expression = typeof label === 'string' ? new RegExp(`^${label}$`) : label;
  const found = root
    .queryAll(node => node.type === 'Pressable')
    .find(
      node =>
        node.props.accessibilityRole === role &&
        expression.test(String(node.props.accessibilityLabel ?? text(node))),
    );
  if (!found) throw new Error(`Accessible ${role} missing: ${expression}`);
  return found;
}
const disabled = (node: TestInstance) =>
  Boolean(node.props.disabled || node.props.accessibilityState?.disabled);
async function press(node: TestInstance) {
  await act(async () => {
    if (!disabled(node)) node.props.onPress();
  });
}

async function show(fixture: OwnershipPanelFixture): Promise<OwnershipTransferPanelView> {
  const rendered = createRoot({ textComponentTypes: ['Text'] });
  roots.push(rendered);
  await act(async () => {
    rendered.render(<OwnershipTransferPanel {...fixture} serverId={serverId} />);
  });
  const root = rendered.container;
  const button = (label: string) => target(root, 'button', label);
  return {
    text: () => text(root),
    errors: () =>
      root
        .queryAll(node => node.type === 'Text')
        .filter(node => node.props.accessibilityRole === 'alert')
        .map(text)
        .join('\n'),
    press: label => press(button(label)),
    pressTwice: async label => {
      const callback = button(label).props.onPress;
      await act(async () => {
        callback();
        callback();
      });
    },
    chooseCandidate: membershipId =>
      press(target(root, 'radio', new RegExp(membershipId))),
    hasCandidate: membershipId => {
      try {
        target(root, 'radio', new RegExp(membershipId));
        return true;
      } catch {
        return false;
      }
    },
    hasButton: label => {
      try {
        button(label);
        return true;
      } catch {
        return false;
      }
    },
    disabled: label => disabled(button(label)),
    back: async () => {
      const modal = root.queryAll(node => node.type === 'Modal')[0];
      await act(async () => modal.props.onRequestClose());
    },
    unmount: async () => {
      await act(async () => rendered.unmount());
      roots.splice(roots.indexOf(rendered), 1);
    },
  };
}

beforeEach(() => setActiveSession(ownerSession));
afterEach(async () => {
  await act(async () => {
    roots.splice(0).forEach(root => root.unmount());
    clearActiveSession();
  });
});

ownershipTransferPanelContract('Android', show);

describe('Android ownership transfer accessibility', () => {
  it('uses native modal semantics, scalable text, and 48-point touch targets', async () => {
    const view = await show(ownershipPanelFixture());
    const root = roots[0].container;
    const modal = root.queryAll(node => node.type === 'Modal')[0];
    expect(modal.props.accessibilityViewIsModal).toBe(true);
    expect(
      root
        .queryAll(node => node.type === 'Text')
        .every(node => node.props.allowFontScaling !== false),
    ).toBe(true);
    for (const node of root.queryAll(item => item.type === 'Pressable')) {
      const style =
        typeof node.props.style === 'function'
          ? node.props.style({ pressed: false })
          : node.props.style;
      expect(
        Object.assign({}, ...[style].flat(Infinity).filter(Boolean)).minHeight,
      ).toBeGreaterThanOrEqual(48);
      expect(node.props.accessibilityState).toBeDefined();
    }
    await view.back();
  });

  it('supports text at 200 percent without disabling scaling', async () => {
    await show(ownershipPanelFixture());
    const labels = roots[0].container.queryAll(node => node.type === 'Text');
    expect(
      labels.every(
        node =>
          node.props.allowFontScaling !== false &&
          (node.props.maxFontSizeMultiplier === undefined ||
            node.props.maxFontSizeMultiplier >= 2),
      ),
    ).toBe(true);
  });
});
