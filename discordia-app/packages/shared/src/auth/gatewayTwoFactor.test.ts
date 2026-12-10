import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearActiveSession, setActiveSession } from './activeSession';
import { createGatewayTwoFactorAdapter } from './gatewayTwoFactor';

const activeSession = {
  accessToken: 'access-token',
  tokenType: 'Bearer' as const,
  accessTokenExpiresAt: '2026-10-22T21:00:00Z',
  sessionExpiresAt: '2026-11-22T21:00:00Z',
  identity: { userId: 'user', sessionId: 'session', isStaff: false },
};

afterEach(clearActiveSession);

describe('Gateway two-factor management adapter', () => {
  it('reads, starts, confirms, and disables through protected exact routes', async () => {
    setActiveSession(activeSession);
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ enabled: false, confirmed_at: null }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            provisioning_uri:
              'otpauth://totp/Discordia%3Aperson%40example.test?secret=JBSWY3DPEHPK3PXP&issuer=Discordia',
            expires_at: '2026-10-22T21:10:00Z',
          }),
          { status: 201 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            recovery_codes: ['ABCD-EFGH-IJKL-MNOP-QRST-UVWX-YZ'],
            confirmed_at: '2026-10-22T21:02:00Z',
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const adapter = createGatewayTwoFactorAdapter({
      apiBaseUrl: 'https://gateway.example.test/',
      fetch: request,
    });

    await expect(adapter.read()).resolves.toEqual({ enabled: false });
    await expect(adapter.start()).resolves.toMatchObject({
      manualKey: 'JBSWY3DPEHPK3PXP',
    });
    await expect(adapter.confirm('123456')).resolves.toEqual({
      recoveryCodes: ['ABCD-EFGH-IJKL-MNOP-QRST-UVWX-YZ'],
      confirmedAt: '2026-10-22T21:02:00Z',
    });
    await expect(adapter.disable('current-password')).resolves.toBeUndefined();

    expect(
      request.mock.calls.map(([url, init]) => [url, init?.method]),
    ).toEqual([
      ['https://gateway.example.test/api/v1/users/me/two-factor', 'GET'],
      ['https://gateway.example.test/api/v1/users/me/two-factor/totp', 'POST'],
      [
        'https://gateway.example.test/api/v1/users/me/two-factor/totp/confirmation',
        'POST',
      ],
      ['https://gateway.example.test/api/v1/users/me/two-factor', 'DELETE'],
    ]);
    for (const [, init] of request.mock.calls) {
      expect(new Headers(init?.headers).get('Authorization')).toBe(
        'Bearer access-token',
      );
      expect(init?.cache).toBe('no-store');
    }
  });

  it('does not send a request without an in-memory session', async () => {
    const request = vi.fn<typeof fetch>();
    const adapter = createGatewayTwoFactorAdapter({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: request,
    });
    await expect(adapter.read()).rejects.toMatchObject({
      code: 'session_expired',
    });
    expect(request).not.toHaveBeenCalled();
  });

  it('keeps uncertain mutations neutral and never retries them', async () => {
    setActiveSession(activeSession);
    const request = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error('offline'));
    const adapter = createGatewayTwoFactorAdapter({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: request,
    });
    await expect(adapter.confirm('123456')).rejects.toMatchObject({
      code: 'request_uncertain',
    });
    expect(request).toHaveBeenCalledOnce();
  });

  it('rejects malformed provisioning material before exposing a manual key', async () => {
    setActiveSession(activeSession);
    const adapter = createGatewayTwoFactorAdapter({
      apiBaseUrl: 'https://gateway.example.test',
      fetch: vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            provisioning_uri: 'https://attacker.example.test/secret',
            expires_at: '2026-10-22T21:10:00Z',
          }),
          { status: 201 },
        ),
      ),
    });
    await expect(adapter.start()).rejects.toMatchObject({
      code: 'unexpected_response',
    });
  });
});
