import { ToastProvider } from '../../components/ui/ActionToast';
import {
  act,
  cleanup,
  fireEvent,
  render as renderBase,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  setAuthenticatedUser,
  InvitationError,
  type CreatedInvitation,
  type Invitation,
  type InvitationsAdapter,
} from '@discordia/shared';
import { InvitationsPanel } from './InvitationsPanel';

const session = {
  accessToken: 'fixture',
  tokenType: 'Bearer' as const,
  accessTokenExpiresAt: '2099-01-01T00:15:00Z',
  sessionExpiresAt: '2099-01-08T00:00:00Z',
  identity: { userId: 'user-1', sessionId: 'login-1', isStaff: false },
};
const row: Invitation = {
  id: '12345678-1111-4111-8111-111111111111',
  serverId: 'server-1',
  createdByUserId: 'user-1',
  createdAt: '2026-09-22T16:00:00Z',
  expiresAt: null,
  maxUses: null,
  useCount: 0,
  revokedAt: null,
};
const created: CreatedInvitation = {
  invitation: row,
  inviteUrl: `https://example.test/invite#token=${'a'.repeat(43)}`,
};
const writeText = vi.fn(async (_value: string) => undefined);
function api(): InvitationsAdapter {
  return {
    list: vi.fn(async () => ({ invitations: [], nextCursor: null })),
    create: vi.fn(async () => created),
    revoke: vi.fn(async () => undefined),
  };
}
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}
async function show(adapter = api()) {
  const view = render(
    <InvitationsPanel serverId="server-1" adapter={adapter} />,
  );
  click('Administrar invitaciones');
  await waitFor(() =>
    expect(
      screen.queryByText('Cargando invitaciones…'),
    ).not.toBeInTheDocument(),
  );
  const create = screen.queryByRole('button', { name: 'Crear invitación' });
  if (create) fireEvent.click(create);
  for (const row of screen.queryAllByRole('button', { name: /^Invitación / }))
    fireEvent.click(row);
  return view;
}
beforeEach(() => {
  clearActiveSession();
  setActiveSession(session);
  setAuthenticatedUser({
    email: 'learner@example.test',
    displayName: 'Learner',
  });
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
});
afterEach(() => {
  cleanup();
  clearActiveSession();
});

describe('Web invitation management', () => {
  it('creates a seven-day invitation by default, copies once, and revokes only after confirmation', async () => {
    const adapter = api();
    vi.mocked(adapter.create).mockImplementation(async () => {
      vi.mocked(adapter.list).mockResolvedValue({
        invitations: [row],
        nextCursor: null,
      });
      return created;
    });
    vi.mocked(adapter.revoke).mockImplementation(async () => {
      vi.mocked(adapter.list).mockResolvedValue({
        invitations: [],
        nextCursor: null,
      });
    });
    await show(adapter);
    expect(
      screen.getByRole('heading', { name: 'Invitaciones del servidor' }),
    ).toHaveFocus();
    expect(
      screen.getByText('No hay invitaciones activas para administrar.'),
    ).toBeInTheDocument();
    click('Crear invitación');
    expect(await screen.findByLabelText('Enlace de invitación')).toHaveValue(
      created.inviteUrl,
    );
    const defaultInput = vi.mocked(adapter.create).mock.calls[0][1];
    expect(defaultInput.maxUses).toBeNull();
    expect(Date.parse(defaultInput.expiresAt!)).toBeGreaterThan(
      Date.now() + 6 * 24 * 60 * 60 * 1_000,
    );
    expect(screen.getByText(/Guardá el enlace/)).toBeInTheDocument();
    click('Copiar enlace');
    await screen.findByText(/Enlace copiado/);
    expect(writeText).toHaveBeenCalledWith(created.inviteUrl);
    click('Revocar invitación 12345678');
    expect(adapter.revoke).not.toHaveBeenCalled();
    expect(
      screen.getByText(/Los miembros que ya se unieron permanecerán/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Cancelar revocación' }),
    ).toHaveFocus();
    click('Cancelar revocación');
    expect(
      screen.getByRole('button', { name: 'Revocar invitación 12345678' }),
    ).toHaveFocus();
    expect(adapter.revoke).not.toHaveBeenCalled();
    click('Revocar invitación 12345678');
    click('Confirmar revocación');
    // Creation is still visible first; revocation waits for its reading interval.
    expect(
      screen.getByText('Invitación creada correctamente.'),
    ).toBeInTheDocument();
    await screen.findByText(/Invitación revocada/, {}, { timeout: 6000 });
    await waitFor(() =>
      expect(
        screen.getByRole('searchbox', {
          name: 'Buscar invitación por identificador',
        }),
      ).toHaveFocus(),
    );
    expect(
      screen.queryByLabelText('Enlace de invitación'),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Revocar invitación 12345678' }),
    ).not.toBeInTheDocument();
    click('Crear invitación');
    await screen.findByLabelText('Enlace de invitación');
    expect(screen.getByText(/Invitación revocada/)).toBeInTheDocument();
  }, 10000);
  it('converts a chosen duration and preserves options after a server rejection', async () => {
    const adapter = api();
    vi.mocked(adapter.create).mockRejectedValueOnce(
      new InvitationError('invalid_input'),
    );
    await show(adapter);
    fireEvent.change(screen.getByLabelText('Límite de usos'), {
      target: { value: '0' },
    });
    click('Crear invitación');
    expect(screen.getByText(/número entero/)).toBeInTheDocument();
    expect(adapter.create).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Límite de usos'), {
      target: { value: '3' },
    });
    fireEvent.change(screen.getByLabelText('Vencimiento'), {
      target: { value: '1h' },
    });
    const submittedAt = Date.now();
    click('Crear invitación');
    await screen.findByText(/El vencimiento debe seguir siendo futuro/);
    expect(screen.getByLabelText('Límite de usos')).toHaveValue('3');
    expect(screen.getByLabelText('Vencimiento')).toHaveValue('1h');
    const input = vi.mocked(adapter.create).mock.calls[0][1];
    expect(input.maxUses).toBe(3);
    expect(Date.parse(input.expiresAt!)).toBeGreaterThanOrEqual(
      submittedAt + 60 * 60 * 1_000,
    );
    expect(Date.parse(input.expiresAt!)).toBeLessThanOrEqual(
      Date.now() + 60 * 60 * 1_000,
    );
    click('Crear invitación');
    await screen.findByLabelText('Enlace de invitación');
    click('Ya guardé el enlace');
    expect(
      screen.queryByLabelText('Enlace de invitación'),
    ).not.toBeInTheDocument();
  });
  it('creates an invitation that never expires when selected', async () => {
    const adapter = api();
    await show(adapter);
    fireEvent.change(screen.getByLabelText('Vencimiento'), {
      target: { value: 'never' },
    });
    click('Crear invitación');
    await screen.findByLabelText('Enlace de invitación');
    expect(adapter.create).toHaveBeenCalledWith(
      'server-1',
      { expiresAt: null, maxUses: null },
      expect.any(AbortSignal),
    );
  });
  it('selects the link for manual copying when the browser denies clipboard access', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    await show();
    click('Crear invitación');
    const field = await screen.findByLabelText<HTMLInputElement>(
      'Enlace de invitación',
    );
    click('Copiar enlace');
    await screen.findByText(/copialo manualmente/);
    expect(field).toHaveFocus();
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe(created.inviteUrl.length);
  });
  it('requires acknowledgement before another create after a lost response', async () => {
    const adapter = api();
    vi.mocked(adapter.create).mockRejectedValueOnce(
      new InvitationError('creation_uncertain'),
    );
    await show(adapter);
    click('Crear invitación');
    await screen.findByText(/La invitación puede haberse creado/);
    expect(
      screen.getByRole('button', { name: 'Crear invitación' }),
    ).toBeDisabled();
    expect(adapter.create).toHaveBeenCalledTimes(1);
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: /un nuevo intento puede crear otra/,
      }),
    );
    click('Crear invitación');
    await screen.findByLabelText('Enlace de invitación');
    expect(adapter.create).toHaveBeenCalledTimes(2);
  });
  it('loads further metadata pages and lets the user retry an unsuccessful revocation', async () => {
    const adapter = api();
    const second = {
      ...row,
      id: '87654321-1111-4111-8111-111111111111',
      expiresAt: '2099-01-01T00:00:00Z',
      maxUses: 2,
      useCount: 1,
    };
    vi.mocked(adapter.list)
      .mockResolvedValueOnce({ invitations: [row], nextCursor: row.id })
      .mockResolvedValueOnce({ invitations: [second], nextCursor: null });
    vi.mocked(adapter.revoke).mockRejectedValueOnce(
      new InvitationError('network_error'),
    );
    await show(adapter);
    click('Cargar más invitaciones');
    await screen.findByRole('button', { name: /^Invitación 87654321/ });
    expect(
      screen.queryByLabelText('Enlace de invitación'),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: /^Invitación 87654321/ }),
    );
    expect(screen.getByText('1 / 2')).toBeInTheDocument();
    click('Revocar invitación 87654321');
    click('Confirmar revocación');
    await screen.findByText(/No pudimos confirmar la operación/);
    expect(
      screen.getByRole('button', { name: /^Invitación 87654321/ }),
    ).toBeInTheDocument();
    click('Confirmar revocación');
    await screen.findByText(/Invitación revocada/);
    expect(adapter.revoke).toHaveBeenCalledTimes(2);
  });
  it('keeps a new link visible when an old pagination cursor loses permission', async () => {
    const adapter = api();
    const formerAdminRow = {
      ...row,
      id: '87654321-1111-4111-8111-111111111111',
      createdByUserId: 'other-user',
    };
    const firstPage = {
      invitations: [formerAdminRow],
      nextCursor: formerAdminRow.id,
    };
    vi.mocked(adapter.list)
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce(firstPage)
      .mockRejectedValueOnce(new InvitationError('unavailable'))
      .mockResolvedValueOnce({ invitations: [row], nextCursor: null });
    await show(adapter);
    click('Crear invitación');
    await screen.findByLabelText('Enlace de invitación');
    await waitFor(() => expect(adapter.list).toHaveBeenCalledTimes(2));
    click('Cargar más invitaciones');
    await waitFor(() => expect(adapter.list).toHaveBeenCalledTimes(4));
    expect(screen.getByLabelText('Enlace de invitación')).toHaveValue(
      created.inviteUrl,
    );
    expect(
      screen.queryByRole('button', { name: /^Invitación 87654321/ }),
    ).not.toBeInTheDocument();
  });
  it.each(['unavailable', 'session_expired', 'service_unavailable'] as const)(
    'shows safe %s feedback and allows a fresh read',
    async (code) => {
      const adapter = api();
      vi.mocked(adapter.list).mockRejectedValueOnce(new InvitationError(code));
      await show(adapter);
      expect(screen.getByRole('alert')).toHaveTextContent(
        new InvitationError(code).message,
      );
      click('Reintentar lista');
      await screen.findByText('No hay invitaciones activas para administrar.');
    },
  );
  it('forgets the link on close while retaining metadata on reopen', async () => {
    const adapter = api();
    await show(adapter);
    click('Crear invitación');
    await screen.findByLabelText('Enlace de invitación');
    vi.mocked(adapter.list).mockResolvedValue({
      invitations: [row],
      nextCursor: null,
    });
    click('Cerrar invitaciones');
    click('Administrar invitaciones');
    await screen.findByRole('button', { name: /^Invitación 12345678/ });
    expect(
      screen.queryByLabelText('Enlace de invitación'),
    ).not.toBeInTheDocument();
  });
  it('keeps a link through access refresh but clears it for a new login by the same user', async () => {
    await show();
    click('Crear invitación');
    await screen.findByLabelText('Enlace de invitación');
    act(() => setActiveSession({ ...session, accessToken: 'rotated' }));
    expect(screen.getByLabelText('Enlace de invitación')).toHaveValue(
      created.inviteUrl,
    );
    act(() =>
      setActiveSession({
        ...session,
        identity: { ...session.identity, sessionId: 'login-2' },
      }),
    );
    expect(
      screen.queryByLabelText('Enlace de invitación'),
    ).not.toBeInTheDocument();
    await screen.findByText('No hay invitaciones activas para administrar.');
  });
  it('discards an in-flight creation after logout', async () => {
    const adapter = api();
    let finish!: (value: CreatedInvitation) => void;
    vi.mocked(adapter.create).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await show(adapter);
    click('Crear invitación');
    expect(screen.getByRole('button', { name: 'Creando…' })).toBeDisabled();
    act(() => clearActiveSession());
    await act(async () => finish(created));
    expect(
      screen.queryByLabelText('Enlace de invitación'),
    ).not.toBeInTheDocument();
    expect(vi.mocked(adapter.create).mock.calls[0][2].aborted).toBe(true);
    expect(screen.getByRole('alert')).toHaveTextContent('La sesión terminó');
  });
});

function render(ui: Parameters<typeof renderBase>[0]) {
  return renderBase(ui, { wrapper: ToastProvider });
}
