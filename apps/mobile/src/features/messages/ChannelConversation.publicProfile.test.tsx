import { act } from 'react';
import { createRoot } from 'test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import {
  setActiveSession,
  clearActiveSession,
  type ChannelMessagesAdapter,
} from '@discordia/shared';
import { ChannelConversation } from './ChannelConversation';
import { PublicProfileProvider } from '../profile/ConnectedPublicProfile';
import {
  publicReaderFixture,
  publicTarget,
} from '../../../../../packages/shared/src/profile/publicProfile.test-support';
import { session as profileSession } from '../../../../../scripts/memberRolesPanel.fixtures';

vi.mock('expo-crypto', () => ({
  randomUUID: vi.fn(() => '77777777-7777-4777-8777-777777777777'),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(clearActiveSession);
async function settle(action: () => void) {
  await act(async () => {
    action();
    await Promise.resolve();
    await Promise.resolve();
  });
}
it('opens the native message author account from the real conversation entry', async () => {
  setActiveSession(profileSession);
  const publicReader = publicReaderFixture();
  const adapter: ChannelMessagesAdapter = {
    loadHistory: async () => ({
      messages: [
        {
          id: 'message',
          serverId: 'server-1',
          channelId: 'channel-1',
          authorId: publicTarget,
          clientMessageId: 'attempt',
          sequence: 1,
          content: 'Other author',
          createdAt: '2026-11-10T12:00:00Z',
          own: false,
        },
      ],
    }),
    connect: async (_context, listener) => {
      listener.onStatus('connected');
      return { send: vi.fn(), close: vi.fn() };
    },
  };
  const root = createRoot({ textComponentTypes: ['Text'] });
  await settle(() =>
    root.render(
      <PublicProfileProvider adapter={publicReader}>
        <ChannelConversation
          serverName="Community"
          serverId="server-1"
          channelName="general"
          channelId="channel-1"
          adapter={adapter}
          back={vi.fn()}
        />
      </PublicProfileProvider>,
    ),
  );
  const entry = root.container.queryAll(
    node =>
      node.type === 'Pressable' &&
      /^Ver perfil/.test(node.props.accessibilityLabel ?? ''),
  )[0];
  await act(async () => entry.props.onPress());
  expect(publicReader.readProfile.mock.calls[0][0]).toBe(publicTarget);
  await act(async () => root.unmount());
  clearActiveSession();
});
