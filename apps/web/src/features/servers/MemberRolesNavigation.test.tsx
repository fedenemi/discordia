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

describe('DIS-184 Web member-role navigation', () => {
  it('offers a separate action without channel-management hints and forwards the supplied boundaries only on open', async () => {
    const fixture = panelFixture();
    show(fixture);
    await screen.findByRole('heading', { name: detail.name });
    openServerManagement('Miembros');
    openServerManagement('Roles y permisos');
    expect(screen.getByRole('button', { name: 'Roles' })).toBeInTheDocument();
    openServerManagement('Miembros');
    expect(
      screen.getByRole('button', { name: 'Roles de miembros' }),
    ).toBeInTheDocument();
    expect(fixture.adapter.listMembers).not.toHaveBeenCalled();
    expect(fixture.profileNamesReader).not.toHaveBeenCalled();
    await act(async () => click('Roles de miembros'));
    expect(
      screen.getByRole('dialog', { name: 'Roles de miembros' }),
    ).toBeInTheDocument();
    expect(fixture.adapter.listMembers).toHaveBeenCalledExactlyOnceWith(
      serverId,
      null,
      expect.any(AbortSignal),
    );
    expect(fixture.profileNamesReader).toHaveBeenCalledExactlyOnceWith(
      roster.members.map((member) => member.userId),
      expect.any(AbortSignal),
    );
    fireEvent.click(
      screen.getByRole('radio', { name: new RegExp(firstMember.membershipId) }),
    );
    expect(fixture.adapter.readMemberRoles).toHaveBeenCalledWith(
      serverId,
      firstMember.membershipId,
      null,
      expect.any(AbortSignal),
    );
  });

  it.each(['button', 'Escape'] as const)(
    'closes by %s and returns focus to the entry action',
    async (method) => {
      const fixture = panelFixture();
      show(fixture);
      await screen.findByRole('heading', { name: detail.name });
      openServerManagement('Miembros');
      openServerManagement('Miembros');
      const entry = screen.getByRole('button', { name: 'Roles de miembros' });
      entry.focus();
      await act(async () => fireEvent.click(entry));
      if (method === 'button') click('Cerrar roles de miembros');
      else fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
      expect(
        screen.queryByRole('dialog', { name: 'Roles de miembros' }),
      ).toBeNull();
      expect(entry).toHaveFocus();
      expect(fixture.adapter.assignRole).not.toHaveBeenCalled();
    },
  );

  it('retires an in-flight name read on leaving server detail and resolves names again on reopen', async () => {
    const fixture = panelFixture();
    const names = deferred<Awaited<ReturnType<ProfileNamesReader>>>();
    fixture.profileNamesReader.mockReturnValueOnce(names.promise);
    const view = show(fixture);
    await screen.findByRole('heading', { name: detail.name });
    openServerManagement('Miembros');
    await act(async () => click('Roles de miembros'));
    await act(async () => {
      window.history.replaceState(null, '', '/home#create');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(fixture.profileNamesReader.mock.calls[0][1].aborted).toBe(true);
    await act(async () =>
      names.resolve(new Map([[firstMember.userId, 'Retired name']])),
    );
    expect(screen.queryByText('Retired name')).toBeNull();
    view.unmount();
    window.history.replaceState(null, '', `/home#server/${serverId}`);
    show(fixture);
    await screen.findByRole('heading', { name: detail.name });
    openServerManagement('Miembros');
    await act(async () => click('Roles de miembros'));
    expect(fixture.profileNamesReader).toHaveBeenCalledTimes(2);
    expect(fixture.adapter.listMembers).toHaveBeenCalledTimes(2);
  });

  it('forwards stable role/name boundaries from App through server navigation', async () => {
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
    await act(async () => click('Roles de miembros'));
    expect(fixture.adapter.listMembers).toHaveBeenCalledTimes(1);
    expect(fixture.profileNamesReader).toHaveBeenCalledTimes(1);
  });
});
