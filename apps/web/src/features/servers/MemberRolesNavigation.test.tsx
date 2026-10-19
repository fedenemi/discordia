import { openServerManagement } from '../../test/serverManagement';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  setAuthenticatedUser,
  mockServersAdapter,
  mockChannelMessagesAdapter,
  type ServerDetail,
} from '@discordia/shared';
import {
  panelFixture,
  deferred,
  roster,
  firstMember,
  serverId,
  session,
  type PanelFixture,
} from '../../../../../scripts/memberRolesPanel.fixtures';
import type { ProfileNamesReader } from '@discordia/shared';
import { ServersScreen } from './ServersScreen';
import { App } from '../../App';

const user = { displayName: 'Demo', email: 'demo@example.test' };
const detail: ServerDetail = {
  id: serverId,
  name: 'Test community',
  ownerMembershipId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  orderVersion: '1',
  canDeleteChannels: false,
  categories: [],
  channels: [],
};
const servers = { ...mockServersAdapter, open: vi.fn(async () => detail) };
function show(fixture: PanelFixture) {
  return render(
    <ServersScreen
      user={user}
      profile={vi.fn()}
      logout={vi.fn()}
      logoutBusy={false}
      logoutError=""
      refreshSession={vi.fn()}
      adapter={servers}
      rolesAdapter={fixture.rolesAdapter}
      memberRolesAdapter={fixture.adapter}
      profileNamesReader={fixture.profileNamesReader}
      messagesAdapter={mockChannelMessagesAdapter}
    />,
  );
}
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}
beforeEach(() => {
  setActiveSession(session);
  setAuthenticatedUser(user);
  window.history.replaceState(null, '', `/home#server/${serverId}`);
});
afterEach(() => {
  cleanup();
  clearActiveSession();
});

describe('Web member directory navigation', () => {
  it('opens the inline searchable roster and reads assignments only for an expanded membership', async () => {
    const fixture = panelFixture();
    show(fixture);
    await screen.findByRole('heading', { name: detail.name });
    expect(fixture.adapter.listMembers).not.toHaveBeenCalled();
    openServerManagement('Miembros');
    const rows = await screen.findAllByRole('button', { name: 'Alex' });
    expect(fixture.adapter.listMembers).toHaveBeenCalledExactlyOnceWith(
      serverId,
      null,
      expect.any(AbortSignal),
    );
    expect(fixture.profileNamesReader).toHaveBeenCalledExactlyOnceWith(
      roster.members.map((m) => m.userId),
      expect.any(AbortSignal),
    );
    expect(fixture.adapter.readMemberRoles).not.toHaveBeenCalled();
    fireEvent.click(rows[0]);
    expect(fixture.adapter.readMemberRoles).toHaveBeenCalledWith(
      serverId,
      firstMember.membershipId,
      null,
      expect.any(AbortSignal),
    );
    expect(
      await screen.findByRole('region', { name: 'Permisos efectivos' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('dialog', { name: 'Roles de miembros' }),
    ).toBeNull();
  });
  it.each(['section', 'channels'] as const)(
    'retains the member owner across %s navigation without mutations',
    async (destination) => {
      const fixture = panelFixture();
      show(fixture);
      await screen.findByRole('heading', { name: detail.name });
      openServerManagement('Miembros');
      fireEvent.click(
        (await screen.findAllByRole('button', { name: 'Alex' }))[0],
      );
      if (destination === 'section') openServerManagement('Roles y permisos');
      else click('Volver a los canales');
      openServerManagement('Miembros');
      expect(fixture.adapter.listMembers).toHaveBeenCalledTimes(1);
      expect(
        screen.getByRole('region', { name: 'Permisos efectivos' }),
      ).toBeInTheDocument();
      expect(fixture.adapter.assignRole).not.toHaveBeenCalled();
    },
  );
  it('retires pending name reads after server departure and ignores their late result', async () => {
    const fixture = panelFixture();
    const pending = deferred<Awaited<ReturnType<ProfileNamesReader>>>();
    fixture.profileNamesReader.mockReturnValueOnce(pending.promise);
    const view = show(fixture);
    await screen.findByRole('heading', { name: detail.name });
    openServerManagement('Miembros');
    await act(async () => Promise.resolve());
    const signal = fixture.profileNamesReader.mock.calls[0][1];
    view.unmount();
    expect(signal.aborted).toBe(true);
    await act(async () =>
      pending.resolve(new Map([[firstMember.userId, 'Late name']])),
    );
    expect(screen.queryByText('Late name')).toBeNull();
  });
  it('forwards role/name adapters from App to the inline directory', async () => {
    const fixture = panelFixture();
    setActiveSession({
      ...session,
      accessTokenExpiresAt: new Date(Date.now() + 600_000).toISOString(),
    });
    render(
      <App
        login={vi.fn()}
        register={vi.fn()}
        logout={vi.fn()}
        refreshSession={vi.fn().mockResolvedValue(undefined)}
        recoveryAdapter={{
          requestPasswordRecovery: vi.fn(),
          resetPassword: vi.fn(),
        }}
        serversAdapter={servers}
        rolesAdapter={fixture.rolesAdapter}
        memberRolesAdapter={fixture.adapter}
        profileNamesReader={fixture.profileNamesReader}
        messagesAdapter={mockChannelMessagesAdapter}
      />,
    );
    await screen.findByRole('heading', { name: detail.name });
    openServerManagement('Miembros');
    await screen.findAllByRole('button', { name: 'Alex' });
    expect(fixture.adapter.listMembers).toHaveBeenCalledTimes(1);
    expect(fixture.profileNamesReader).toHaveBeenCalledTimes(1);
  });
});
