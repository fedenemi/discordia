import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackHandler } from 'react-native';
import {
  clearActiveSession,
  setActiveSession,
  type ChannelMessagesAdapter,
  type MentionOptionsReader,
  type ProfileNamesReader,
  type SendChannelMessage,
} from '@discordia/shared';
import {
  mentionUserId,
  mentionUser,
  mentionMessageFixture,
  mentionNames,
} from '../../../../../packages/shared/src/messages/mentions.testFixtures';
import { session } from '../../../../../packages/shared/src/messages/messageSearch.testFixtures';
import { ChannelConversation } from './ChannelConversation';

const serverId = mentionMessageFixture.serverId;
const channelId = mentionMessageFixture.channelId;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('expo-crypto', () => ({
  randomUUID: vi.fn(() => 'test-client-message-id'),
}));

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
    BackHandler: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    Pressable: host('Pressable'),
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  };
});

beforeEach(() => {
  setActiveSession(session);
});

afterEach(() => {
  clearActiveSession();
  vi.clearAllMocks();
});

function findNode(
  root: TestInstance,
  predicate: (node: TestInstance) => boolean,
): TestInstance | undefined {
  return root.queryAll(predicate)[0];
}

function input(root: TestInstance) {
  const target = root.queryAll(node => node.type === 'TextInput')[0];
  if (!target) throw new Error('Message composer was not rendered');
  return target;
}

async function settle(action: () => void | Promise<void> = () => undefined) {
  await act(async () => {
    await action();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function mockAdapter(
  sendFn = vi.fn<(cmd: SendChannelMessage) => Promise<typeof mentionMessageFixture>>(),
): ChannelMessagesAdapter {
  return {
    loadHistory: vi.fn(async () => ({ messages: [mentionMessageFixture] })),
    connect: vi.fn(async (_context, listener) => {
      listener.onStatus('connected');
      return {
        send: sendFn,
        close: vi.fn(),
      };
    }),
  };
}

describe('ChannelConversation mentions (Mobile)', () => {
  it('renders approved mentions with highlight styling and accessible TalkBack label', async () => {
    const adapter = mockAdapter();
    const profileNamesReader: ProfileNamesReader = vi.fn(async () => mentionNames);
    const view: Root = createRoot({ textComponentTypes: ['Text'] });

    try {
      await settle(() => {
        view.render(
          <ChannelConversation
            serverName="Discordia Test"
            serverId={serverId}
            channelName="general"
            channelId={channelId}
            adapter={adapter}
            profileNamesReader={profileNamesReader}
            back={vi.fn()}
          />,
        );
      });
      await settle();

      const mentionNode = findNode(
        view.container,
        (node: TestInstance) => node.props.accessibilityLabel === 'Mención a @Lucía 🚀',
      );
      expect(mentionNode).toBeDefined();
      expect(mentionNode?.props.accessibilityRole).toBe('text');
    } finally {
      await settle(() => view.unmount());
    }
  });

  it('opens mention selector upon typing @, supports touch selection and Back dismissal', async () => {
    const sent: SendChannelMessage[] = [];
    const adapter = mockAdapter(
      vi.fn(async cmd => {
        sent.push(cmd);
        return {
          ...mentionMessageFixture,
          content: cmd.content,
        };
      }),
    );
    const mentionReader: MentionOptionsReader = vi.fn(async () => ({
      options: [mentionUser],
      nextCursor: null,
      canMentionEveryone: true,
    }));
    const profileNamesReader: ProfileNamesReader = vi.fn(async () => mentionNames);
    const view: Root = createRoot({ textComponentTypes: ['Text'] });

    try {
      await settle(() => {
        view.render(
          <ChannelConversation
            serverName="Discordia Test"
            serverId={serverId}
            channelName="general"
            channelId={channelId}
            adapter={adapter}
            mentionOptionsReader={mentionReader}
            profileNamesReader={profileNamesReader}
            back={vi.fn()}
          />,
        );
      });
      await settle();

      const inputNode = input(view.container);

      // Typing @ opens the selector
      await settle(() => {
        inputNode.props.onChangeText('@');
        inputNode.props.onSelectionChange({
          nativeEvent: { selection: { start: 1, end: 1 } },
        });
      });
      await settle();

      const selectorNode = findNode(
        view.container,
        (node: TestInstance) =>
          node.props.accessibilityLabel === 'Sugerencias de menciones',
      );
      expect(selectorNode).toBeDefined();

      const optionButton = findNode(
        view.container,
        (node: TestInstance) =>
          node.props.accessibilityLabel === 'Mencionar Usuario Lucía 🚀',
      );
      expect(optionButton).toBeDefined();

      // Touching the option selects it
      await settle(() => {
        optionButton?.props.onPress();
      });

      // Send the message
      const sendButton = findNode(
        view.container,
        (node: TestInstance) =>
          node.props.accessibilityRole === 'button' &&
          node.props.accessibilityLabel === 'Enviar mensaje',
      );
      expect(sendButton).toBeDefined();

      await settle(() => {
        sendButton?.props.onPress();
      });

      expect(sent).toHaveLength(1);
      expect(sent[0].content).toBe(`<@${mentionUserId}>`);

      // Typing @ again opens the selector
      await settle(() => {
        inputNode.props.onChangeText('@');
        inputNode.props.onSelectionChange({
          nativeEvent: { selection: { start: 1, end: 1 } },
        });
      });
      await settle();

      expect(
        findNode(
          view.container,
          (node: TestInstance) =>
            node.props.accessibilityLabel === 'Sugerencias de menciones',
        ),
      ).toBeDefined();

      // Verify BackHandler registered and intercepts back press
      const backCallback = vi
        .mocked(BackHandler.addEventListener)
        .mock.calls.at(-1)?.[1] as (() => boolean) | undefined;
      expect(backCallback).toBeDefined();

      // Invoking hardware back dismisses selector and returns true
      let handled = false;
      await settle(() => {
        handled = backCallback?.() ?? false;
      });
      expect(handled).toBe(true);

      const closedSelector = view.container.queryAll(
        (node: TestInstance) =>
          node.props.accessibilityLabel === 'Sugerencias de menciones',
      );
      expect(closedSelector).toHaveLength(0);
    } finally {
      await settle(() => view.unmount());
    }
  });

  it('shows partial search notice when hasMore is true', async () => {
    const adapter = mockAdapter();
    const mentionReader: MentionOptionsReader = vi.fn(async () => ({
      options: [mentionUser],
      nextCursor: 'page-2',
      canMentionEveryone: false,
    }));
    const profileNamesReader: ProfileNamesReader = vi.fn(async () => mentionNames);
    const view: Root = createRoot({ textComponentTypes: ['Text'] });

    try {
      await settle(() => {
        view.render(
          <ChannelConversation
            serverName="Discordia Test"
            serverId={serverId}
            channelName="general"
            channelId={channelId}
            adapter={adapter}
            mentionOptionsReader={mentionReader}
            profileNamesReader={profileNamesReader}
            back={vi.fn()}
          />,
        );
      });
      await settle();

      const inputNode = input(view.container);

      await settle(() => {
        inputNode.props.onChangeText('@');
        inputNode.props.onSelectionChange({
          nativeEvent: { selection: { start: 1, end: 1 } },
        });
      });
      await settle();

      const noticeText = findNode(
        view.container,
        (node: TestInstance) =>
          node.type === 'Text' &&
          node.children.join('') === 'La búsqueda solo abarca las páginas cargadas.',
      );
      expect(noticeText).toBeDefined();

      const moreButton = findNode(
        view.container,
        (node: TestInstance) =>
          node.props.accessibilityLabel === 'Cargar más resultados de mención',
      );
      expect(moreButton).toBeDefined();
    } finally {
      await settle(() => view.unmount());
    }
  });
});
