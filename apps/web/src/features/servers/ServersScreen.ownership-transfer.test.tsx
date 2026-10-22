import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  mockAuthAdapter,
  mockChannelMessagesAdapter,
  mockServersAdapter,
  setActiveSession,
  setAuthenticatedUser,
  type ServerDetail,
  type ServersAdapter,
} from '@discordia/shared';
import { App } from '../../App';
import { testRolesAdapter } from '../../test/rolesAdapter';
import {
  firstRosterPage,
  ownerMembershipId,
  ownershipPanelFixture,
  pendingTransfer,
  serverId,
  targetMembershipId,
  targetSession,
} from '../../../../../scripts/ownershipTransferPanel.fixtures';

const detail = (owner: string): ServerDetail => ({
  id: serverId,
  name: 'Ownership community',
  ownerMembershipId: owner,
  orderVersion: '1',
  canDeleteChannels: false,
  categories: [],
  channels: [],
});

beforeEach(() => {
  setAuthenticatedUser({
    displayName: 'Transfer target',
    email: 'target@example.test',
  });
  setActiveSession({
    ...targetSession,
    accessTokenExpiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
  });
  window.history.replaceState(null, '', `/home#server/${serverId}`);
});

afterEach(() => {
  cleanup();
  clearActiveSession();
});

describe('Web ownership transfer server navigation', () => {
  it('threads the adapters, confirms acceptance, and refreshes the displayed owner', async () => {
    const panel = ownershipPanelFixture();
    vi.mocked(panel.adapter.pending).mockResolvedValue(pendingTransfer);
    vi.mocked(panel.membersAdapter.listMembers).mockResolvedValue({
      ...firstRosterPage,
      nextCursor: null,
    });
    const servers: ServersAdapter = {
      ...mockServersAdapter,
      open: vi
        .fn<ServersAdapter['open']>()
        .mockResolvedValueOnce(detail(ownerMembershipId))
        .mockResolvedValue(detail(targetMembershipId)),
    };
    render(
      <App
        login={mockAuthAdapter.login}
        register={mockAuthAdapter.register}
        logout={vi.fn(async () => undefined)}
        refreshSession={vi.fn(async () => undefined)}
        recoveryAdapter={mockAuthAdapter}
        serversAdapter={servers}
        rolesAdapter={testRolesAdapter}
        memberRolesAdapter={panel.membersAdapter}
        profileNamesReader={panel.profileNamesReader}
        ownershipTransfersAdapter={panel.adapter}
        messagesAdapter={mockChannelMessagesAdapter}
      />,
    );
    await screen.findByRole('heading', { name: 'Ownership community' });
    fireEvent.click(
      screen.getByRole('button', { name: 'Administrar servidor' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Transferir propiedad' }),
    );
    const owner = await screen.findByRole('group', {
      name: 'Propietario actual',
    });
    expect(owner).toHaveTextContent(ownerMembershipId);
    fireEvent.click(
      screen.getByRole('button', { name: 'Aceptar transferencia' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirmar aceptación' }),
    );
    await waitFor(() => expect(servers.open).toHaveBeenCalledTimes(2));
    expect(
      within(
        screen.getByRole('group', { name: 'Propietario actual' }),
      ).getByText(targetMembershipId),
    ).toBeInTheDocument();
  });

  it('returns keyboard focus to the transfer entry after closing the panel', async () => {
    const panel = ownershipPanelFixture();
    const servers: ServersAdapter = {
      ...mockServersAdapter,
      open: vi.fn(async () => detail(ownerMembershipId)),
    };
    render(
      <App
        login={mockAuthAdapter.login}
        register={mockAuthAdapter.register}
        logout={vi.fn(async () => undefined)}
        refreshSession={vi.fn(async () => undefined)}
        recoveryAdapter={mockAuthAdapter}
        serversAdapter={servers}
        rolesAdapter={testRolesAdapter}
        memberRolesAdapter={panel.membersAdapter}
        profileNamesReader={panel.profileNamesReader}
        ownershipTransfersAdapter={panel.adapter}
        messagesAdapter={mockChannelMessagesAdapter}
      />,
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Administrar servidor' }),
    );
    const entry = await screen.findByRole('button', {
      name: 'Transferir propiedad',
    });
    fireEvent.click(entry);
    fireEvent.keyDown(
      await screen.findByRole('dialog', {
        name: 'Transferencia de propiedad',
      }),
      { key: 'Escape' },
    );
    await waitFor(() => expect(entry).toHaveFocus());
  });
});
