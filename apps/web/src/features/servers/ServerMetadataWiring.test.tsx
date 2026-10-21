import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  ServerMetadataSessionProvider,
  mockServersAdapter,
  mockChannelMessagesAdapter,
  type SettingsLiveListener,
} from '@discordia/shared';
import {
  session,
  serverId,
  otherServerId,
} from '../../../../../packages/shared/src/notifications/unreadLive.test-support';
import { ServersScreen } from './ServersScreen';
import { testRolesAdapter } from '../../test/rolesAdapter';
afterEach(() => {
  cleanup();
  clearActiveSession();
});
it('watches actual unopened rail entries and releases filtered-out scopes', async () => {
  setActiveSession(session);
  window.history.replaceState(null, '', '/home');
  const servers = [
    {
      id: serverId,
      name: 'Alpha',
      ownerMembershipId: session.identity.userId,
      settingsVersion: '7',
    },
    {
      id: otherServerId,
      name: 'Beta',
      ownerMembershipId: session.identity.userId,
      settingsVersion: '7',
    },
  ];
  const feeds: {
    ids: readonly string[];
    listener: SettingsLiveListener;
    signal: AbortSignal;
  }[] = [];
  const open = vi.fn().mockResolvedValue({
    ...servers[1],
    name: 'Updated Beta',
    settingsVersion: '8',
    orderVersion: '1',
    channels: [],
    categories: [],
  });
  const adapter = {
    ...mockServersAdapter,
    open,
    list: vi.fn().mockResolvedValue({ servers, nextCursor: null }),
    settingsLive: {
      connect: (
        ids: readonly string[],
        listener: SettingsLiveListener,
        signal: AbortSignal,
      ) => {
        feeds.push({ ids, listener, signal });
      },
    },
  };
  render(
    <ServerMetadataSessionProvider adapter={adapter}>
      <ServersScreen
        rolesAdapter={testRolesAdapter}
        user={{ displayName: 'Alex', email: 'fixture@example.test' }}
        profile={vi.fn()}
        logout={vi.fn()}
        logoutBusy={false}
        logoutError=""
        refreshSession={vi.fn()}
        adapter={adapter}
        messagesAdapter={mockChannelMessagesAdapter}
      />
    </ServerMetadataSessionProvider>,
  );
  await waitFor(() =>
    expect(feeds.at(-1)?.ids).toEqual([serverId, otherServerId]),
  );
  expect(open).not.toHaveBeenCalled();
  await act(async () => feeds.at(-1)!.listener.invalidated(otherServerId, '8'));
  expect(
    await screen.findByRole('button', { name: 'Ir a Updated Beta' }),
  ).toBeTruthy();
  fireEvent.click(
    screen.getByRole('button', { name: 'Expandir barra lateral' }),
  );
  fireEvent.change(screen.getByRole('searchbox'), {
    target: { value: 'Alpha' },
  });
  await waitFor(() => expect(feeds.at(-1)?.ids).toEqual([serverId]));
});
