import { describe, expect, it, vi } from 'vitest';

import { createGatewayPasswordRecovery } from './gatewayPasswordRecovery';

const gateway = 'https://gateway.example.test/';
const credentials = {
  resetId: '00000000-0000-4000-8000-000000000301',
  token: 'r'.repeat(43),
};

describe('Gateway password recovery', () => {
  it('requests a generic recovery response with a normalized email', async () => {
    const request = vi.fn(async () => new Response('{}', { status: 202 }));
    const adapter = createGatewayPasswordRecovery(gateway, request);

    await expect(
      adapter.requestPasswordRecovery(' Learner@Example.Test '),
    ).resolves.toBeUndefined();
    expect(request).toHaveBeenCalledWith(
      'https://gateway.example.test/api/v1/users/password-recovery-requests',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ email: 'learner@example.test' }),
      }),
    );
  });

  it.each([
    [429, {}, 'recovery_rate_limited', 'Esperá un minuto'],
    [503, {}, 'recovery_unavailable', 'no está disponible'],
    [
      422,
      { code: 'invalid_email' },
      'invalid_email',
      'correo electrónico válido',
    ],
  ] as const)(
    'maps request status %s to safe feedback',
    async (status, body, code, message) => {
      const adapter = createGatewayPasswordRecovery(
        gateway,
        vi.fn(
          async () =>
            new Response(JSON.stringify(body), {
              status,
              headers: { 'Content-Type': 'application/json' },
            }),
        ),
      );

      const result = expect(
        adapter.requestPasswordRecovery('learner@example.test'),
      ).rejects;
      await result.toMatchObject({ code });
      await result.toThrow(message);
    },
  );

  it('submits recovery proof and both password fields without creating a session', async () => {
    const request = vi.fn(async () => new Response(null, { status: 204 }));
    const adapter = createGatewayPasswordRecovery(gateway, request);

    await expect(
      adapter.resetPassword({
        ...credentials,
        newPassword: 'CorrectPassword1',
        newPasswordConfirmation: 'CorrectPassword1',
      }),
    ).resolves.toBeUndefined();
    expect(request).toHaveBeenCalledWith(
      'https://gateway.example.test/api/v1/users/password-resets',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          reset_id: credentials.resetId,
          token: credentials.token,
          new_password: 'CorrectPassword1',
          new_password_confirmation: 'CorrectPassword1',
        }),
      }),
    );
  });

  it.each([
    [400, 'invalid_recovery_link', 'invalid_recovery_link', 'no es válido'],
    [422, 'weak_password', 'weak_password', '8 caracteres'],
    [
      422,
      'password_confirmation_mismatch',
      'password_confirmation_mismatch',
      'no coinciden',
    ],
  ] as const)(
    'maps reset status %s and %s without exposing backend detail',
    async (status, backendCode, code, message) => {
      const adapter = createGatewayPasswordRecovery(
        gateway,
        vi.fn(
          async () =>
            new Response(
              JSON.stringify({ code: backendCode, message: 'private detail' }),
              { status, headers: { 'Content-Type': 'application/json' } },
            ),
        ),
      );
      const result = expect(
        adapter.resetPassword({
          ...credentials,
          newPassword: 'CorrectPassword1',
          newPasswordConfirmation: 'CorrectPassword1',
        }),
      ).rejects;

      await result.toMatchObject({ code });
      await result.toThrow(message);
      await result.not.toThrow('private detail');
    },
  );

  it('uses safe operation-specific errors for network and unknown responses', async () => {
    const offline = createGatewayPasswordRecovery(
      gateway,
      vi.fn(async () => {
        throw new Error('socket detail');
      }),
    );
    await expect(
      offline.requestPasswordRecovery('learner@example.test'),
    ).rejects.toMatchObject({ code: 'recovery_failed' });

    const unexpected = createGatewayPasswordRecovery(
      gateway,
      vi.fn(async () => new Response('upstream detail', { status: 502 })),
    );
    await expect(
      unexpected.resetPassword({
        ...credentials,
        newPassword: 'CorrectPassword1',
        newPasswordConfirmation: 'CorrectPassword1',
      }),
    ).rejects.toMatchObject({ code: 'password_reset_failed' });
  });
});
