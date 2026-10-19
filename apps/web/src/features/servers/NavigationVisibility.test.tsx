import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  mockServersAdapter,
  type NavigationLiveListener,
  type ServerDetail,
} from '@discordia/shared';
import { session } from '../../../../../packages/shared/src/notifications/unreadLive.test-support';
import { testRolesAdapter } from '../../test/rolesAdapter';
import { ServerDetails } from './ServerViews';

afterEach(() => {
  cleanup();
  clearActiveSession();
});

it('automatically withdraws and restores entries without exposing empty synthetic groups', async () => {
  setActiveSession(session);
  let listener!: NavigationLiveListener;
  const detail: ServerDetail = {
    id: 'server',
    name: 'Community',
    ownerMembershipId: '00000000-0000-4000-8000-000000000001',
    orderVersion: '1',
    categories: [],
    channels: [
      {
        id: 'text',
        name: 'protected',
        kind: 'text',
        position: 0,
        version: 1,
      },
    ],
  };
  const adapter = {
    ...mockServersAdapter,
    open: vi.fn(async () => detail),
    navigationLive: {
      connect: (_id: string, next: NavigationLiveListener) => {
        listener = next;
      },
    },
  };
  render(
    <ServerDetails
      id={detail.id}
      adapter={adapter}
      rolesAdapter={testRolesAdapter}
      back={vi.fn()}
      openChannel={vi.fn()}
    />,
  );
  await screen.findByRole('button', { name: 'Abrir canal protected' });
  act(() => listener.ready('1'));
  await waitFor(() => expect(adapter.open).toHaveBeenCalledTimes(2));
  adapter.open.mockResolvedValue({ ...detail, channels: [] });
  act(() => listener.invalidated('2'));
  await screen.findByText('No hay canales disponibles.');
  expect(
    screen.queryByRole('button', { name: 'Abrir canal protected' }),
  ).toBeNull();
  expect(screen.queryByRole('heading', { name: 'General' })).toBeNull();
  adapter.open.mockResolvedValue(detail);
  act(() => listener.invalidated('3'));
  await screen.findByRole('button', { name: 'Abrir canal protected' });
});
