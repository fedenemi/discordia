import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  RoleError,
  setActiveSession,
} from '@discordia/shared';
import { MemberRolesEntry } from './MemberRolesEntry';
import {
  assignmentPage,
  change,
  deferred,
  firstMember,
  panelFixture,
  secondRole,
  serverId,
  session,
} from '../../../../../scripts/memberRolesPanel.fixtures';

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

describe.each([false, true])('member-role focus (inline: %s)', (inline) => {
  it.each(['success', 'rejected', 'uncertain'] as const)(
    'keeps keyboard dismissal usable after a %s removal',
    async (outcome) => {
      const fixture = panelFixture();
      const write = deferred<typeof change>();
      const read = deferred<typeof assignmentPage>();
      vi.mocked(fixture.adapter.removeRole).mockReturnValue(write.promise);
      vi.mocked(fixture.adapter.readMemberRoles)
        .mockResolvedValueOnce(assignmentPage)
        .mockReturnValue(read.promise);
      render(
        <MemberRolesEntry {...fixture} serverId={serverId} inline={inline} />,
      );
      if (inline) {
        fireEvent.click(
          (await screen.findAllByRole('button', { name: 'Alex' }))[0],
        );
      } else {
        fireEvent.click(
          screen.getByRole('button', {
            name: 'Roles de miembros',
          }),
        );
        fireEvent.click(
          await screen.findByRole('radio', {
            name: new RegExp(firstMember.membershipId),
          }),
        );
        fireEvent.click(screen.getByRole('radio', { name: /posición 1/ }));
      }
      const action = await screen.findByRole('button', {
        name: inline ? /^Quitar rol Study\s+TEAM$/ : 'Quitar rol',
      });
      await waitFor(() => expect(action).toBeEnabled());
      action.focus();
      fireEvent.click(action);
      const surface = screen.getByRole(inline ? 'region' : 'dialog', {
        name: inline ? 'Roles del miembro' : 'Roles de miembros',
      });
      expect(surface).toHaveFocus();
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      expect(surface).toBeInTheDocument();
      await act(async () => {
        if (outcome === 'success')
          write.resolve({ ...change, assigned: false });
        else
          write.reject(
            new RoleError(
              outcome === 'uncertain' ? 'assignment_uncertain' : 'forbidden',
            ),
          );
      });
      if (outcome !== 'rejected') {
        expect(fixture.adapter.readMemberRoles).toHaveBeenCalledTimes(2);
        fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
        expect(surface).toBeInTheDocument();
        await act(async () =>
          read.resolve({
            ...assignmentPage,
            accessVersion: '2',
            assignedRoleIds: [],
          }),
        );
      }
      expect(surface.contains(document.activeElement)).toBe(true);
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      expect(surface).not.toBeInTheDocument();
      const opener = inline
        ? screen.getAllByRole('button', { name: 'Alex' })[0]
        : screen.getByRole('button', {
            name: 'Roles de miembros',
          });
      expect(opener).toHaveFocus();
      expect(fixture.adapter.removeRole).toHaveBeenCalledTimes(1);
      expect(fixture.adapter.assignRole).not.toHaveBeenCalled();
    },
  );
});

it('focuses the inline roles region before assigning and does not pull focus back after a later choice', async () => {
  const fixture = panelFixture();
  const write = deferred<typeof change>();
  vi.mocked(fixture.adapter.assignRole).mockReturnValue(write.promise);
  render(
    <>
      <button>Other section</button>
      <MemberRolesEntry {...fixture} serverId={serverId} inline />
    </>,
  );
  fireEvent.click((await screen.findAllByRole('button', { name: 'Alex' }))[0]);
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: /^Quitar rol Study\s+TEAM$/ }),
    ).toBeEnabled(),
  );
  const input = screen.getByRole('combobox');
  fireEvent.change(input, { target: { value: secondRole.name } });
  fireEvent.click(screen.getByRole('option'));
  const action = screen.getByRole('button', {
    name: 'Añadir rol',
  });
  action.focus();
  fireEvent.click(action);
  expect(
    screen.getByRole('region', { name: 'Roles del miembro' }),
  ).toHaveFocus();
  const outside = screen.getByRole('button', { name: 'Other section' });
  outside.focus();
  await act(async () => write.reject(new RoleError('forbidden')));
  expect(outside).toHaveFocus();
  expect(fixture.adapter.assignRole).toHaveBeenCalledTimes(1);
});
