import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  mockChannelMessagesAdapter,
  mockServersAdapter,
  ServerError,
  setAuthenticatedUser,
  type ServersAdapter,
} from '@discordia/shared';
import { ModerationPanel } from './ModerationPanel';
import { ServersScreen } from './ServersScreen';

const serverId = '10000000-0000-4000-8000-000000000001';
const membershipId = '20000000-0000-4000-8000-000000000001';
const secondMembershipId = '20000000-0000-4000-8000-000000000002';
const muteId = '30000000-0000-4000-8000-000000000001';
const expiresAt = '2026-10-06T12:15:00.000Z';
const user = { displayName: 'Moderadora', email: 'moderator@example.test' };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function service(canModerateMembers: boolean) {
  const listModeratableMembers = vi.fn().mockResolvedValue({
    members: [
      {
        membershipId,
        displayName: 'Ana',
        currentMute: null,
      },
    ],
    nextCursor: null,
  });
  const applyMemberMute = vi.fn().mockResolvedValue({
    id: muteId,
    membershipId,
    expiresAt,
  });
  const revokeMemberMute = vi.fn().mockResolvedValue(undefined);
  const adapter = {
    ...mockServersAdapter,
    open: vi.fn().mockResolvedValue({
      id: serverId,
      name: 'La Taberna',
      channels: [],
      canDeleteChannels: false,
      canModerateMembers,
    }),
    listModeratableMembers,
    applyMemberMute,
    revokeMemberMute,
  } as unknown as ServersAdapter;
  return {
    adapter,
    listModeratableMembers,
    applyMemberMute,
    revokeMemberMute,
  };
}

function show(adapter: ServersAdapter) {
  render(
    <ServersScreen
      user={user}
      profile={vi.fn()}
      logout={vi.fn()}
      logoutBusy={false}
      logoutError=""
      refreshSession={vi.fn().mockResolvedValue(undefined)}
      adapter={adapter}
      messagesAdapter={mockChannelMessagesAdapter}
    />,
  );
}

beforeEach(() => {
  clearActiveSession();
  setAuthenticatedUser(user);
  window.history.replaceState(null, '', `/home#server/${serverId}`);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Web temporary member moderation', () => {
  it('does not expose member data or actions without the current capability', async () => {
    const current = service(false);
    show(current.adapter);

    await screen.findByRole('heading', { name: 'La Taberna' });
    expect(screen.queryByRole('heading', { name: 'Moderación' })).toBeNull();
    expect(current.listModeratableMembers).not.toHaveBeenCalled();
  });

  it('shows member loading, error, manual refresh, and recovery states', async () => {
    const pending = deferred<{
      members: {
        membershipId: string;
        displayName: string;
        currentMute: null;
      }[];
      nextCursor: null;
    }>();
    const current = service(true);
    current.listModeratableMembers
      .mockReset()
      .mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce(new Error('private upstream details'))
      .mockResolvedValueOnce({
        members: [{ membershipId, displayName: 'Ana', currentMute: null }],
        nextCursor: null,
      });
    show(current.adapter);

    expect(await screen.findByText('Cargando miembros…')).toBeInTheDocument();
    pending.resolve({ members: [], nextCursor: null });
    await screen.findByRole('button', { name: 'Actualizar miembros' });
    fireEvent.click(
      screen.getByRole('button', { name: 'Actualizar miembros' }),
    );
    expect(
      await screen.findByText('No pudimos cargar los miembros.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('private upstream details')).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Reintentar miembros' }),
    );
    expect(await screen.findByText('Ana')).toBeInTheDocument();
    expect(current.listModeratableMembers).toHaveBeenCalledTimes(3);
  });

  it('blocks invalid duration and applies a positive duration to the selected member', async () => {
    const current = service(true);
    show(current.adapter);

    expect(
      await screen.findByRole('heading', { name: 'Moderación' }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(current.listModeratableMembers).toHaveBeenCalledWith(serverId),
    );
    expect(screen.getByText('Ana')).toBeInTheDocument();
    expect(screen.queryByText(membershipId)).toBeNull();

    const duration = screen.getByLabelText('Duración del mute en minutos');
    fireEvent.change(duration, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar mute' }));
    expect(current.applyMemberMute).not.toHaveBeenCalled();
    expect(
      screen.getByText('Ingresá una duración mayor que cero.'),
    ).toBeInTheDocument();

    fireEvent.change(duration, { target: { value: '15' } });
    const beforeApply = Date.now();
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar mute' }));
    await waitFor(() => expect(current.applyMemberMute).toHaveBeenCalledOnce());
    const afterApply = Date.now();
    const [calledServer, calledMembership, input] =
      current.applyMemberMute.mock.calls[0];
    expect(calledServer).toBe(serverId);
    expect(calledMembership).toBe(membershipId);
    expect(Date.parse(input.expiresAt)).toBeGreaterThanOrEqual(
      beforeApply + 15 * 60_000,
    );
    expect(Date.parse(input.expiresAt)).toBeLessThanOrEqual(
      afterApply + 15 * 60_000,
    );
    expect(input.requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(await screen.findByText(/Mute vigente hasta/)).toBeInTheDocument();
  });

  it('loads another page and applies the mute to the explicitly selected member', async () => {
    const current = service(true);
    current.listModeratableMembers
      .mockReset()
      .mockResolvedValueOnce({
        members: [{ membershipId, displayName: 'Ana', currentMute: null }],
        nextCursor: 'page-2',
      })
      .mockResolvedValueOnce({
        members: [
          {
            membershipId: secondMembershipId,
            displayName: 'Bea',
            currentMute: { id: muteId, expiresAt },
          },
        ],
        nextCursor: null,
      });
    show(current.adapter);

    await screen.findByText('Ana');
    fireEvent.click(
      screen.getByRole('button', { name: 'Cargar más miembros' }),
    );
    expect(await screen.findByText('Bea')).toBeInTheDocument();
    expect(current.listModeratableMembers).toHaveBeenNthCalledWith(
      2,
      serverId,
      'page-2',
    );
    fireEvent.change(screen.getByLabelText('Miembro'), {
      target: { value: secondMembershipId },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar mute' }));

    await waitFor(() => expect(current.applyMemberMute).toHaveBeenCalledOnce());
    expect(current.applyMemberMute.mock.calls[0][1]).toBe(secondMembershipId);
    expect(screen.getByText(/Mute vigente hasta/)).toHaveTextContent(
      new Date(expiresAt).toLocaleString('es-AR'),
    );
  });

  it('refreshes after deterministic errors without offering an idempotent retry', async () => {
    const current = service(true);
    current.listModeratableMembers
      .mockResolvedValueOnce({
        members: [{ membershipId, displayName: 'Ana', currentMute: null }],
        nextCursor: null,
      })
      .mockResolvedValueOnce({
        members: [
          {
            membershipId: secondMembershipId,
            displayName: 'Bea',
            currentMute: null,
          },
        ],
        nextCursor: null,
      });
    current.applyMemberMute.mockRejectedValueOnce(
      new ServerError('El mute cambió. Actualizá los miembros.'),
    );
    show(current.adapter);
    await screen.findByText('Ana');

    fireEvent.click(screen.getByRole('button', { name: 'Aplicar mute' }));

    expect(
      await screen.findByText('El mute cambió. Actualizá los miembros.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Reintentar mute' }),
    ).toBeNull();
    await waitFor(() =>
      expect(current.listModeratableMembers).toHaveBeenCalledTimes(2),
    );
    expect(await screen.findByText('Bea')).toBeInTheDocument();
  });

  it('uses a valid UUID when the browser randomUUID API is unavailable', async () => {
    vi.stubGlobal('crypto', {});
    const current = service(true);
    show(current.adapter);
    await screen.findByText('Ana');

    fireEvent.click(screen.getByRole('button', { name: 'Aplicar mute' }));

    await waitFor(() => expect(current.applyMemberMute).toHaveBeenCalledOnce());
    expect(current.applyMemberMute.mock.calls[0][2].requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  it('revalidates the selected member when the server changes', async () => {
    const current = service(true);
    current.listModeratableMembers
      .mockReset()
      .mockResolvedValueOnce({
        members: [{ membershipId, displayName: 'Ana', currentMute: null }],
        nextCursor: null,
      })
      .mockResolvedValueOnce({
        members: [
          {
            membershipId: secondMembershipId,
            displayName: 'Bea',
            currentMute: null,
          },
        ],
        nextCursor: null,
      });
    const rendered = render(
      <ModerationPanel serverId={serverId} adapter={current.adapter} />,
    );
    await screen.findByText('Ana');

    rendered.rerender(
      <ModerationPanel
        serverId="10000000-0000-4000-8000-000000000002"
        adapter={current.adapter}
      />,
    );

    expect(await screen.findByText('Bea')).toBeInTheDocument();
    expect(screen.getByLabelText('Miembro')).toHaveValue(secondMembershipId);
  });

  it('keeps one request identity after an uncertain result and revokes the exact mute', async () => {
    const current = service(true);
    current.applyMemberMute
      .mockRejectedValueOnce(
        new ServerError('No pudimos confirmar el resultado.', true),
      )
      .mockResolvedValueOnce({ id: muteId, membershipId, expiresAt });
    show(current.adapter);
    await screen.findByText('Ana');
    fireEvent.change(screen.getByLabelText('Duración del mute en minutos'), {
      target: { value: '15' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar mute' }));
    expect(
      await screen.findByRole('button', { name: 'Reintentar mute' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar mute' }));
    await waitFor(() =>
      expect(current.applyMemberMute).toHaveBeenCalledTimes(2),
    );
    expect(current.applyMemberMute.mock.calls[1][2].requestId).toBe(
      current.applyMemberMute.mock.calls[0][2].requestId,
    );

    fireEvent.click(
      await screen.findByRole('button', { name: 'Levantar mute de Ana' }),
    );
    await waitFor(() =>
      expect(current.revokeMemberMute).toHaveBeenCalledExactlyOnceWith(
        serverId,
        membershipId,
        muteId,
      ),
    );
  });
});
