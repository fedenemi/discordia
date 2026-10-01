import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, getActiveSession } from './activeSession';
import { createGatewayRegistration } from './gatewayRegistration';

const sessionResponse = {
  access_token: 'access',
  token_type: 'Bearer',
  access_token_expires_at: 'later',
  session_expires_at: 'later',
  identity: { user_id: 'user', session_id: 'session', is_staff: false },
};

afterEach(() => {
  vi.unstubAllGlobals();
  clearActiveSession();
});

describe('Gateway account registration', () => {
  it('creates the account, stores its session, and returns presentation identity', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify(sessionResponse), { status: 201 }),
        ),
    );

    await expect(
      createGatewayRegistration(
        'https://gateway.example.test',
        'cookie',
      )({
        username: ' New User ',
        email: ' NEW@example.test ',
        password: 'Password1',
      }),
    ).resolves.toEqual({
      displayName: 'New User',
      email: 'new@example.test',
    });
    expect(getActiveSession()?.accessToken).toBe('access');
  });

  it('activates only a completely validated recovery session', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 504 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ access_token: 'incomplete' }), {
            status: 201,
          }),
        ),
    );

    const request = createGatewayRegistration(
      'https://gateway.example.test',
      'cookie',
    )({
      username: 'New User',
      email: 'new@example.test',
      password: 'Password1',
    });

    await expect(request).rejects.toMatchObject({
      code: 'registration_uncertain',
    });
    await expect(request).rejects.toThrow(
      'No pudimos confirmar la creación de la cuenta. Intentá iniciar sesión antes de volver a registrarte.',
    );
    expect(getActiveSession()).toBeUndefined();
  });

  it.each([
    [409, 'email_in_use', 'Ese correo electrónico ya está en uso.'],
    [422, 'invalid_email', 'Ingresá un correo electrónico válido.'],
    [422, 'weak_password', 'Usá al menos 8 caracteres'],
    [422, 'invalid_display_name', 'Ingresá un nombre de usuario válido.'],
  ] as const)('maps %s %s to safe feedback', async (status, code, message) => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ code, message: 'backend detail' }), {
          status,
        }),
      ),
    );

    const request = createGatewayRegistration(
      'https://gateway.example.test',
      'cookie',
    )({
      username: 'User',
      email: 'user@example.test',
      password: 'Password1',
    });
    await expect(request).rejects.toMatchObject({ code });
    await expect(request).rejects.toThrow(message);
    expect(getActiveSession()).toBeUndefined();
  });
});
