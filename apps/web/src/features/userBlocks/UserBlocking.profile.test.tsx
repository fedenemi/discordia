import { useState } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  UserBlocksProvider,
  clearActiveSession,
  setActiveSession,
  setAuthenticatedUser,
  type UserBlocksAdapter,
} from '@discordia/shared';
import { ProfileScreen } from '../profile/ProfileScreen';

const userId = '10000000-0000-4000-8000-000000000003';
const profile = {
  displayName: 'Alex',
  avatarUrl: null,
  description: 'Original description',
  registeredAt: '2026-09-01',
};

function adapter(
  overrides: Partial<UserBlocksAdapter> = {},
): UserBlocksAdapter {
  return {
    list: vi
      .fn()
      .mockResolvedValueOnce({
        blocks: [{ userId, blockedAt: '2026-10-20T00:00:00Z' }],
        nextCursor: null,
      })
      .mockResolvedValue({ blocks: [], nextCursor: null }),
    state: vi.fn(async () => false),
    block: vi.fn(async () => undefined),
    unblock: vi.fn(async () => undefined),
    ...overrides,
  };
}

function ProfileWithBlocks({ blocks }: { blocks: UserBlocksAdapter }) {
  const [open, setOpen] = useState(true);
  return (
    <UserBlocksProvider adapter={blocks}>
      <ProfileScreen
        open={open}
        initialEditing
        onBack={() => setOpen(false)}
        reader={async () => profile}
        updater={vi.fn(async () => profile)}
      />
    </UserBlocksProvider>
  );
}

async function openConfirmation(blocks: UserBlocksAdapter) {
  const view = render(<ProfileWithBlocks blocks={blocks} />);
  const profileDialog = screen.getByRole('dialog', { name: 'Editar perfil' });
  const name = await screen.findByLabelText('Nombre');
  fireEvent.change(name, { target: { value: 'Unchanged draft' } });
  const trigger = await screen.findByRole('button', { name: 'Desbloquear' });
  trigger.focus();
  fireEvent.click(trigger);
  const confirmation = await screen.findByRole('dialog', {
    name: '¿Desbloquear a Usuario?',
  });
  return { ...view, profileDialog, confirmation, trigger, name };
}

function requestEscape(dialog: HTMLElement) {
  const event = new Event('cancel', { bubbles: true, cancelable: true });
  fireEvent(dialog, event);
  return event;
}

beforeEach(() => {
  setAuthenticatedUser({ displayName: 'Alex', email: 'alex@example.test' });
  setActiveSession({
    accessToken: 'access-token',
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2099-01-01T00:00:00Z',
    sessionExpiresAt: '2099-01-08T00:00:00Z',
    identity: {
      userId: '10000000-0000-4000-8000-000000000001',
      sessionId: '10000000-0000-4000-8000-000000000002',
      isStaff: false,
    },
  });
});
afterEach(() => {
  cleanup();
  clearActiveSession();
});

describe('Profile unblock confirmation', () => {
  it.each(['button', 'escape', 'backdrop'])(
    'opens a native modal and cancels through %s without closing Profile',
    async (dismissal) => {
      const blocks = adapter();
      const { profileDialog, confirmation, trigger, name } =
        await openConfirmation(blocks);
      expect(confirmation).toBeInstanceOf(HTMLDialogElement);
      expect(confirmation).toHaveAttribute('open');
      expect(confirmation.parentElement).toBe(document.body);
      expect(profileDialog).toHaveAttribute('open');
      expect(
        within(confirmation).getByRole('button', { name: 'Cancelar' }),
      ).toHaveFocus();
      if (dismissal === 'button')
        fireEvent.click(
          within(confirmation).getByRole('button', { name: 'Cancelar' }),
        );
      else if (dismissal === 'escape')
        expect(requestEscape(confirmation).defaultPrevented).toBe(true);
      else expect(fireEvent.pointerDown(confirmation)).toBe(false);
      expect(confirmation).not.toBeInTheDocument();
      expect(screen.getByRole('dialog', { name: 'Editar perfil' })).toBe(
        profileDialog,
      );
      expect(name).toHaveValue('Unchanged draft');
      expect(trigger).toHaveFocus();
      expect(blocks.unblock).not.toHaveBeenCalled();
      expect(blocks.block).not.toHaveBeenCalled();
      expect(document.body.style.overflow).toBe('hidden');
      fireEvent.click(screen.getByRole('button', { name: 'Cerrar perfil' }));
      await waitFor(() => expect(profileDialog).not.toHaveAttribute('open'));
      expect(document.body.style.overflow).toBe('');
    },
  );

  it('keeps both modals open while pending, sends once, then refreshes the list and focuses its heading', async () => {
    let finish!: () => void;
    const blocks = adapter({
      unblock: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      ),
    });
    const { profileDialog, confirmation, name } =
      await openConfirmation(blocks);
    fireEvent.click(
      within(confirmation).getByRole('button', { name: 'Desbloquear' }),
    );
    const pending = within(confirmation).getByRole('button', {
      name: 'Confirmando…',
    });
    expect(pending).toBeDisabled();
    expect(
      within(confirmation).getByRole('button', { name: 'Cancelar' }),
    ).toBeDisabled();
    fireEvent.click(pending);
    expect(requestEscape(confirmation).defaultPrevented).toBe(true);
    expect(fireEvent.pointerDown(confirmation)).toBe(false);
    expect(confirmation).toHaveAttribute('open');
    expect(profileDialog).toHaveAttribute('open');
    expect(blocks.unblock).toHaveBeenCalledOnce();
    await act(async () => finish());
    await screen.findByText('No bloqueaste a ningún usuario.');
    expect(confirmation).not.toBeInTheDocument();
    expect(profileDialog).toHaveAttribute('open');
    expect(name).toHaveValue('Unchanged draft');
    expect(
      screen.getByRole('heading', { name: 'Usuarios bloqueados' }),
    ).toHaveFocus();
    expect(blocks.state).toHaveBeenCalledOnce();
    expect(blocks.list).toHaveBeenCalledTimes(2);
    expect(document.body.style.overflow).toBe('hidden');
  });

  it('releases Profile scroll locking when leaving with its confirmation open', async () => {
    const { unmount, confirmation, profileDialog } =
      await openConfirmation(adapter());
    unmount();
    expect(confirmation).not.toHaveAttribute('open');
    expect(profileDialog).not.toHaveAttribute('open');
    expect(document.body.style.overflow).toBe('');
  });
});
