import type { ReactNode } from 'react';
import { ToastProvider } from '../../components/ui/ActionToast';
import {
  act,
  cleanup,
  fireEvent,
  render as renderBase,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LiveGatewayProvider,
  refreshProfileSummaries,
  clearActiveSession,
  setActiveSession,
} from '@discordia/shared';
import { MemberRolesPanel } from './MemberRolesPanel';
import { PublicProfileProvider } from '../profile/ConnectedPublicProfile';
import { publicReaderFixture } from '../../../../../packages/shared/src/profile/publicProfile.test-support';
import { fakeLiveGateway } from '../../../../../packages/shared/src/live/liveGateway.test-support';
import {
  firstMember,
  secondMember,
} from '../../../../../scripts/memberRolesPanel.fixtures';
import {
  memberRolesPanelContract,
  type MemberRolesPanelView,
} from '../../../../../scripts/memberRolesPanel.contract';
import {
  panelFixture,
  roster,
  serverId,
  session,
  type PanelFixture,
} from '../../../../../scripts/memberRolesPanel.fixtures';

const button = (label: string) => screen.getByRole('button', { name: label });

it('opens a directory account ID without using its separate membership incarnation or changing roles', async () => {
  setActiveSession(session);
  const fixture = panelFixture(),
    publicReader = publicReaderFixture();
  renderBase(
    <ToastProvider>
      <PublicProfileProvider adapter={publicReader}>
        <MemberRolesPanel {...fixture} serverId={serverId} inline />
      </PublicProfileProvider>
    </ToastProvider>,
  );
  const entries = await screen.findAllByRole('button', { name: /^Ver perfil/ });
  expect(entries).toHaveLength(2);
  fireEvent.click(entries[1]);
  await screen.findByText('Public biography');
  expect(publicReader.readProfile.mock.calls[0][0]).toBe(secondMember.userId);
  expect(fixture.adapter.assignRole).not.toHaveBeenCalled();
  expect(fixture.adapter.removeRole).not.toHaveBeenCalled();
});
const member = (id: string) =>
  screen.getByRole('radio', { name: new RegExp(id) });
const role = (position: number) =>
  screen.getByRole('radio', {
    name: new RegExp(`posición ${position}(?:\\D|$)`, 'i'),
  });
const isDisabled = (node: HTMLElement) =>
  node.matches(':disabled') || node.getAttribute('aria-disabled') === 'true';
function text(node: HTMLElement) {
  return node.textContent ?? '';
}
async function click(node: HTMLElement) {
  await act(async () => {
    if (!isDisabled(node)) fireEvent.click(node);
  });
}
/** What the panel shows after a failed or stale read of each collection. */
const retryLabels = {
  members: 'Reintentar miembros',
  roles: 'Reintentar roles',
  assignments: 'Reintentar asignaciones',
} as const;
/** The live events that make a healthy collection read again. A role event
 * whose payload cannot be trusted makes the catalog reload instead of patching. */
const liveCues: Record<
  keyof typeof retryLabels,
  [string, Record<string, unknown>][]
> = {
  members: [['server.member.joined', {}]],
  roles: [['server.role.deleted', { role_id: 'untrusted' }]],
  assignments: [
    ['server.member.roles_updated', { user_id: firstMember.userId }],
    ['server.member.roles_updated', { user_id: secondMember.userId }],
  ],
};
let live = fakeLiveGateway();
async function show(
  fixture: PanelFixture,
  scopeId = serverId,
): Promise<MemberRolesPanelView> {
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(<MemberRolesPanel {...fixture} serverId={scopeId} />);
  });
  return {
    text: () => text(view.container),
    group: (label) => text(screen.getByRole('group', { name: label })),
    statuses: () => screen.queryAllByRole('status').map(text).join('\n'),
    errors: () => screen.queryAllByRole('alert').map(text).join('\n'),
    chooseMember: (id) => click(member(id)),
    chooseRole: (position) => click(role(position)),
    press: (label) => click(button(label)),
    reread: async (collection) => {
      const retry = screen.queryByRole('button', {
        name: retryLabels[collection],
      });
      if (retry) return click(retry);
      await act(async () => {
        for (const [event, data] of liveCues[collection])
          live.emit(event, data, scopeId);
      });
    },
    pressTwice: async (label) => {
      const target = button(label);
      await act(async () => {
        fireEvent.click(target);
        fireEvent.click(target);
      });
    },
    disabled: (label) => isDisabled(button(label)),
    memberDisabled: (id) => isDisabled(member(id)),
    roleDisabled: (position) => isDisabled(role(position)),
    back: async () => {
      await act(async () => {
        fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
      });
    },
    update: async (next, nextId) => {
      await act(async () =>
        view.rerender(<MemberRolesPanel {...next} serverId={nextId} />),
      );
    },
    unmount: async () => {
      await act(async () => view.unmount());
    },
  };
}
beforeEach(() => {
  live = fakeLiveGateway();
  setActiveSession(session);
});
afterEach(() => {
  cleanup();
  clearActiveSession();
});
memberRolesPanelContract('Web', show);

describe('DIS-184 Web keyboard and announcements', () => {
  it('has a named dialog, labelled choices and status announcements', async () => {
    await show(panelFixture());
    expect(
      screen.getByRole('dialog', { name: 'Roles de miembros' }),
    ).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByRole('group', { name: 'Miembros' })).toBeInTheDocument();
    expect(
      screen.getByRole('group', { name: 'Catálogo de roles' }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('status').length).toBeGreaterThan(0);
  });

  it('contains forward/reverse Tab navigation and closes with Escape only when settled', async () => {
    const fixture = panelFixture();
    const view = await show(fixture);
    const dialog = screen.getByRole('dialog', { name: 'Roles de miembros' });
    const controls = [
      ...dialog.querySelectorAll<HTMLElement>(
        'button:not(:disabled),input:not(:disabled),select:not(:disabled),[tabindex="0"]',
      ),
    ];
    expect(controls.length).toBeGreaterThan(1);
    const first = controls[0];
    const last = controls[controls.length - 1];
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(first).toHaveFocus();
    first.focus();
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(last).toHaveFocus();
    await view.back();
    expect(fixture.onClose).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    'contains Tab from the initially focused dialog (Shift: %s)',
    async (shiftKey) => {
      await show(panelFixture());
      const dialog = screen.getByRole('dialog', { name: 'Roles de miembros' });
      expect(dialog).toHaveFocus();
      const controls = dialog.querySelectorAll<HTMLElement>(
        'button:not(:disabled),input:not(:disabled),select:not(:disabled),[tabindex="0"]',
      );
      expect(controls.length).toBeGreaterThan(0);
      const target = controls.item(shiftKey ? controls.length - 1 : 0);
      expect(fireEvent.keyDown(dialog, { key: 'Tab', shiftKey })).toBe(false);
      expect(target).toHaveFocus();
    },
  );

  it('keeps an empty partial roster inconclusive until later member pages load', async () => {
    const fixture = panelFixture();
    const cursor = 'empty-page-continuation';
    vi.mocked(fixture.adapter.listMembers)
      .mockResolvedValueOnce({ ...roster, members: [], nextCursor: cursor })
      .mockResolvedValueOnce(roster);
    const view = await show(fixture);
    expect(view.group('Miembros')).toMatch(/parcial/i);
    expect(view.group('Miembros')).not.toMatch(/no hay miembros/i);
    expect(view.group('Miembros')).not.toMatch(/lista completa/i);
    expect(view.disabled('Cargar más miembros')).toBe(false);
    expect(fixture.profileNamesReader).not.toHaveBeenCalled();
    await view.press('Cargar más miembros');
    expect(fixture.adapter.listMembers).toHaveBeenNthCalledWith(
      2,
      serverId,
      cursor,
      expect.any(AbortSignal),
    );
    expect(view.group('Miembros')).toContain(roster.members[0].membershipId);
    expect(view.group('Miembros')).toContain('Alex');
    expect(view.group('Miembros')).toMatch(/miembros completos/i);
  });
});

function render(ui: Parameters<typeof renderBase>[0]) {
  return renderBase(ui, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <LiveGatewayProvider gateway={live.gateway}>
        <ToastProvider>{children}</ToastProvider>
      </LiveGatewayProvider>
    ),
  });
}

it.each([false, true])(
  'shows and clears member status (inline %s) after refresh',
  async (inline) => {
    const fixture = panelFixture();
    let status = 'Studying';
    const summaries = vi.fn(
      async (ids: readonly string[]) =>
        new Map(
          ids.map((id) => [
            id,
            { displayName: 'Alex', avatarUrl: null, customStatus: status },
          ]),
        ),
    );
    Object.assign(fixture.profileNamesReader, { readSummaries: summaries });
    await act(async () => {
      render(
        <MemberRolesPanel {...fixture} serverId={serverId} inline={inline} />,
      );
    });
    expect(screen.getAllByText('Studying').length).toBeGreaterThan(0);
    status = '';
    await act(async () => refreshProfileSummaries(true));
    expect(screen.queryByText('Studying')).not.toBeInTheDocument();
    expect(fixture.profileNamesReader).not.toHaveBeenCalled();
  },
);

it('offers no retry while every collection is healthy and one after a failed roster read', async () => {
  const fixture = panelFixture();
  vi.mocked(fixture.adapter.listMembers)
    .mockResolvedValueOnce(roster)
    .mockRejectedValueOnce(new Error('offline'));
  const view = await show(fixture);
  for (const label of Object.values(retryLabels))
    expect(screen.queryByRole('button', { name: label })).toBeNull();
  // A member joined elsewhere: the roster reads again by itself, and fails.
  await view.reread('members');
  expect(fixture.adapter.listMembers).toHaveBeenCalledTimes(2);
  expect(
    screen.getByRole('button', { name: retryLabels.members }),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: retryLabels.roles })).toBeNull();
});
