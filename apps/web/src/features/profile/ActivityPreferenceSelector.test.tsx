import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  setAuthenticatedUser,
  type OwnProfile,
  type ProfileReader,
  type ProfileUpdater,
} from '@discordia/shared';
import { ActivityPreferenceSelector } from './ActivityPreferenceSelector';
import { ToastProvider } from '../../components/ui/ActionToast';

const session = {
  identity: { userId: 'u1', sessionId: 's1' },
  accessToken: 'tok-123',
};

const user = {
  id: 'u1',
  email: 'test@example.com',
  displayName: 'Test User',
};

const baseProfile: OwnProfile = {
  displayName: 'Test User',
  description: 'Bio',
  avatarUrl: null,
  registeredAt: '2026-01-01T00:00:00Z',
  activityPreference: 'automatic',
};

describe('ActivityPreferenceSelector (Web)', () => {
  beforeEach(() => {
    setActiveSession(session as any);
    setAuthenticatedUser(user);
  });

  afterEach(() => {
    clearActiveSession();
  });

  it('renders confirmed preference and options', async () => {
    let resolveProfile!: (p: OwnProfile) => void;
    const readerPromise = new Promise<OwnProfile>((res) => {
      resolveProfile = res;
    });
    const reader: ProfileReader = vi.fn().mockReturnValue(readerPromise);
    const updater: ProfileUpdater = vi.fn();

    render(
      <ToastProvider>
        <ActivityPreferenceSelector reader={reader} updater={updater} />
      </ToastProvider>,
    );

    expect(screen.getByText('Cargando estado…')).toBeInTheDocument();

    await act(async () => {
      resolveProfile(baseProfile);
    });

    await waitFor(() => {
      expect(screen.getByText('Confirmado: Automático')).toBeInTheDocument();
    });

    const select = screen.getByRole('combobox', {
      name: 'Elegir estado de actividad',
    });
    expect(select).toBeInTheDocument();
    expect(
      screen.getByRole('option', { name: 'Automático' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('option', { name: 'No molestar' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('option', { name: 'Invisible' }),
    ).toBeInTheDocument();
  });

  it('disables save when selected value matches confirmed preference', async () => {
    const reader: ProfileReader = vi.fn().mockResolvedValue(baseProfile);
    const updater: ProfileUpdater = vi.fn();

    await act(async () => {
      render(
        <ToastProvider>
          <ActivityPreferenceSelector reader={reader} updater={updater} />
        </ToastProvider>,
      );
    });

    await waitFor(() => {
      expect(screen.getByText('Confirmado: Automático')).toBeInTheDocument();
    });

    const saveBtn = screen.getByRole('button', { name: 'Guardar estado' });
    expect(saveBtn).toBeDisabled();

    // Select different option -> button enabled
    const select = screen.getByRole('combobox', {
      name: 'Elegir estado de actividad',
    });
    await act(async () => {
      fireEvent.change(select, { target: { value: 'do_not_disturb' } });
    });
    expect(saveBtn).toBeEnabled();

    // Select same option back -> button disabled
    await act(async () => {
      fireEvent.change(select, { target: { value: 'automatic' } });
    });
    expect(saveBtn).toBeDisabled();
  });

  it('saves explicitly chosen preference and updates confirmed display', async () => {
    let currentPref = 'automatic';
    const reader: ProfileReader = vi.fn().mockImplementation(async () => ({
      ...baseProfile,
      activityPreference: currentPref as any,
    }));
    const updater: ProfileUpdater = vi
      .fn()
      .mockImplementation(async (input) => {
        currentPref = input.activityPreference!;
        return { ...baseProfile, activityPreference: currentPref as any };
      });

    await act(async () => {
      render(
        <ToastProvider>
          <ActivityPreferenceSelector reader={reader} updater={updater} />
        </ToastProvider>,
      );
    });

    await waitFor(() => {
      expect(screen.getByText('Confirmado: Automático')).toBeInTheDocument();
    });

    const select = screen.getByRole('combobox', {
      name: 'Elegir estado de actividad',
    });
    await act(async () => {
      fireEvent.change(select, { target: { value: 'invisible' } });
    });

    const saveBtn = screen.getByRole('button', { name: 'Guardar estado' });
    await act(async () => {
      fireEvent.click(saveBtn);
    });

    expect(updater).toHaveBeenCalledWith({ activityPreference: 'invisible' });

    await waitFor(() => {
      expect(screen.getByText('Confirmado: Invisible')).toBeInTheDocument();
    });
    expect(saveBtn).toBeDisabled();
  });

  it('handles uncertain save when reconciliation read fails, blocks further saves and provides retry', async () => {
    let readCount = 0;
    const reader: ProfileReader = vi.fn().mockImplementation(async () => {
      readCount++;
      if (readCount === 1) {
        return { ...baseProfile, activityPreference: 'automatic' };
      }
      if (readCount === 2) {
        // Recovery read fails -> state becomes uncertain
        throw new Error('network down');
      }
      // Manual refresh succeeds
      return { ...baseProfile, activityPreference: 'do_not_disturb' };
    });
    // PATCH times out
    const updater: ProfileUpdater = vi
      .fn()
      .mockRejectedValue(new Error('timeout'));

    await act(async () => {
      render(
        <ToastProvider>
          <ActivityPreferenceSelector reader={reader} updater={updater} />
        </ToastProvider>,
      );
    });

    await waitFor(() => {
      expect(screen.getByText('Confirmado: Automático')).toBeInTheDocument();
    });

    const select = screen.getByRole('combobox', {
      name: 'Elegir estado de actividad',
    });
    await act(async () => {
      fireEvent.change(select, { target: { value: 'do_not_disturb' } });
    });

    const saveBtn = screen.getByRole('button', { name: 'Guardar estado' });
    await act(async () => {
      fireEvent.click(saveBtn);
    });

    // Alert shown, save disabled
    await waitFor(() => {
      expect(
        screen.getByText(
          'No pudimos confirmar el guardado. Consultá el perfil antes de intentar nuevamente.',
        ),
      ).toBeInTheDocument();
    });
    expect(saveBtn).toBeDisabled();

    // Reconcile via "Consultar perfil"
    const reconcileBtn = screen.getByRole('button', {
      name: 'Consultar perfil',
    });
    await act(async () => {
      fireEvent.click(reconcileBtn);
    });

    await waitFor(() => {
      expect(screen.getByText('Confirmado: No molestar')).toBeInTheDocument();
    });
    expect(
      screen.queryByText(
        'No pudimos confirmar el guardado. Consultá el perfil antes de intentar nuevamente.',
      ),
    ).not.toBeInTheDocument();
  });
  it('recovers when the initial preference read fails', async () => {
    const reader = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(baseProfile);
    render(<ActivityPreferenceSelector reader={reader} updater={vi.fn()} />);
    const retry = await screen.findByRole('button', {
      name: 'Reintentar consulta',
    });
    fireEvent.click(retry);
    expect(
      await screen.findByText('Confirmado: Automático'),
    ).toBeInTheDocument();
    expect(reader).toHaveBeenCalledTimes(2);
  });
});
