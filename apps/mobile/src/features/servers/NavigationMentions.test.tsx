import { act, createElement, useEffect, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { useActionToasts, type ServerChannel } from '@discordia/shared';
import { MobileChannelEntry } from './MobileChannelEntry';
import { ToastProvider } from '../../components/ui/ActionToast';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('react-native', async () => {
  const { nativePresentation } = await import('../../../tests/nativePresentation');
  function host(name: string) {
    return function Host({
      children,
      ...props
    }: PropsWithChildren<Record<string, unknown>>) {
      return createElement(name, props, children);
    };
  }
  return {
    ...nativePresentation,
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    Pressable: host('Pressable'),
    StyleSheet: { create: (styles: unknown) => styles },
  };
});

function findNode(
  root: TestInstance,
  predicate: (node: TestInstance) => boolean,
): TestInstance | undefined {
  return root.queryAll(predicate)[0];
}

async function settle(action: () => void | Promise<void> = () => undefined) {
  await act(async () => {
    await action();
    await Promise.resolve();
    await Promise.resolve();
  });
}

const textChannel: ServerChannel = {
  id: '20000000-0000-4000-8000-000000000001',
  name: 'general',
  kind: 'text',
  position: 0,
  version: 1,
};

const emptyPresence = {
  members: [],
  connected: false,
  connecting: false,
  disconnecting: false,
  error: null,
  join: vi.fn(),
  leave: vi.fn(),
};

describe('Navigation Mentions (Mobile)', () => {
  it('displays @ badge and accessible label for channel with pending mentions', async () => {
    const view: Root = createRoot({ textComponentTypes: ['Text'] });

    try {
      await settle(() => {
        view.render(
          <MobileChannelEntry
            channel={textChannel}
            unread={true}
            hasMention={true}
            canManageChannels={false}
            managementDisabled={false}
            openChannel={vi.fn()}
            edit={vi.fn()}
            move={vi.fn()}
            remove={vi.fn()}
            presence={emptyPresence as any}
          />,
        );
      });

      const buttonNode = findNode(
        view.container,
        (node: TestInstance) =>
          node.props.accessibilityLabel === 'Abrir canal general, menciones pendientes',
      );
      expect(buttonNode).toBeDefined();

      const badgeNode = findNode(
        view.container,
        (node: TestInstance) => node.props.accessibilityLabel === 'Menciones pendientes',
      );
      expect(badgeNode).toBeDefined();
    } finally {
      await settle(() => view.unmount());
    }
  });

  it('displays ordinary unread badge when there is unread activity without mentions', async () => {
    const view: Root = createRoot({ textComponentTypes: ['Text'] });

    try {
      await settle(() => {
        view.render(
          <MobileChannelEntry
            channel={textChannel}
            unread={true}
            hasMention={false}
            canManageChannels={false}
            managementDisabled={false}
            openChannel={vi.fn()}
            edit={vi.fn()}
            move={vi.fn()}
            remove={vi.fn()}
            presence={emptyPresence as any}
          />,
        );
      });

      const buttonNode = findNode(
        view.container,
        (node: TestInstance) =>
          node.props.accessibilityLabel === 'Abrir canal general, actividad sin leer',
      );
      expect(buttonNode).toBeDefined();

      const mentionBadge = findNode(
        view.container,
        (node: TestInstance) => node.props.accessibilityLabel === 'Menciones pendientes',
      );
      expect(mentionBadge).toBeUndefined();
    } finally {
      await settle(() => view.unmount());
    }
  });

  it('renders ActionToast with distinct @ icon for notification-mention', async () => {
    function ToastTrigger() {
      const toasts = useActionToasts();
      useEffect(() => {
        toasts?.publish('Te mencionaron', 'success', 'notification-mention');
      }, [toasts]);
      return null;
    }

    const view: Root = createRoot({ textComponentTypes: ['Text'] });

    try {
      await settle(() => {
        view.render(
          <ToastProvider>
            <ToastTrigger />
          </ToastProvider>,
        );
      });

      const messageNode = findNode(
        view.container,
        (node: TestInstance) =>
          node.type === 'Text' && node.children.join('') === 'Te mencionaron',
      );
      expect(messageNode).toBeDefined();

      const iconNode = findNode(
        view.container,
        (node: TestInstance) => node.type === 'Text' && node.children.join('') === '@',
      );
      expect(iconNode).toBeDefined();
    } finally {
      await settle(() => view.unmount());
    }
  });
});
