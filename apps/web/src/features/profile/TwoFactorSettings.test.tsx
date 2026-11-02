import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { TwoFactorAdapter } from '@discordia/shared';
import { TwoFactorSettings } from './TwoFactorSettings';

function adapter(enabled = false): TwoFactorAdapter {
  return {
    read: vi.fn().mockResolvedValue({ enabled }),
    start: vi.fn().mockResolvedValue({
      provisioningUri:
        'otpauth://totp/Discordia%3Aperson%40example.test?secret=JBSWY3DPEHPK3PXP&issuer=Discordia',
      manualKey: 'JBSWY3DPEHPK3PXP',
      expiresAt: '2026-10-22T21:10:00Z',
    }),
    confirm: vi.fn().mockResolvedValue({
      recoveryCodes: ['ABCD-EFGH', 'IJKL-MNOP'],
      confirmedAt: '2026-10-22T21:02:00Z',
    }),
    disable: vi.fn().mockResolvedValue(undefined),
  };
}

describe('Web two-factor settings', () => {
  it('shows accessible QR/manual setup and one-time recovery codes', async () => {
    const service = adapter();
    render(<TwoFactorSettings adapter={service} sessionKey="user:session" />);
    expect(await screen.findByText('Estado:')).toHaveTextContent('Desactivada');

    fireEvent.click(screen.getByRole('button', { name: 'Activar 2FA' }));
    expect(
      await screen.findByRole('img', {
        name: 'Código QR para configurar la aplicación autenticadora',
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('JBSWY3DPEHPK3PXP')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Código de seis dígitos'), {
      target: { value: '123456' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirmar activación' }),
    );
    expect(await screen.findByText('ABCD-EFGH')).toBeInTheDocument();
    expect(screen.getByText(/Se muestran una sola vez/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Ya los guardé' }));
    await waitFor(() => expect(screen.queryByText('ABCD-EFGH')).toBeNull());
    expect(screen.getByText('Activa')).toBeInTheDocument();
  });

  it('requires explicit password-confirmed disable and blocks duplicate requests', async () => {
    let finish!: () => void;
    const service = adapter(true);
    vi.mocked(service.disable).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    render(<TwoFactorSettings adapter={service} sessionKey="user:session" />);
    await screen.findByText('Activa');
    fireEvent.click(screen.getByRole('button', { name: 'Desactivar 2FA' }));
    fireEvent.change(screen.getByLabelText('Contraseña actual'), {
      target: { value: 'current-password' },
    });
    const confirm = screen.getByRole('button', { name: 'Desactivar 2FA' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(service.disable).toHaveBeenCalledOnce();
    expect(service.disable).toHaveBeenCalledWith('current-password');
    finish();
    await waitFor(() =>
      expect(screen.getByText('Desactivada')).toBeInTheDocument(),
    );
  });
});
