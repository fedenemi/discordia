import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, getActiveSession } from './activeSession';
import { createGatewayGoogleLogin, GoogleLoginError } from './googleLogin';

const challenge = { challenge: 'a'.repeat(43), nonce: 'b'.repeat(64) };
const session = {
  access_token: 'discordia-access',
  token_type: 'Bearer',
  access_token_expires_at: '2026-10-20T12:15:00Z',
  session_expires_at: '2026-10-27T12:00:00Z',
  identity: { user_id: 'user', session_id: 'session', is_staff: false },
  user: { email: 'learner@example.org', display_name: 'Learner' },
};
const json = (body: unknown, status = 201) =>
  new Response(JSON.stringify(body), { status });
afterEach(clearActiveSession);

describe('Google session exchange', () => {
  it('obtains nonce-bound proof and adopts only Discordia credentials', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json(challenge))
      .mockResolvedValueOnce(json(session));
    const proof = vi.fn().mockResolvedValue('google-proof');
    const controller = new AbortController();
    const login = createGatewayGoogleLogin({
      apiBaseUrl: 'https://gateway.example',
      delivery: 'cookie',
      proofProvider: proof,
      fetch: fetcher,
    });
    expect(await login({ signal: controller.signal })).toEqual({
      email: session.user.email,
      displayName: 'Learner',
    });
    expect(proof).toHaveBeenCalledWith(
      challenge.nonce,
      expect.any(AbortSignal),
    );
    expect(fetcher.mock.calls[1][1].credentials).toBe('include');
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({
      challenge: challenge.challenge,
      id_token: 'google-proof',
      refresh_token_delivery: 'cookie',
    });
    expect(getActiveSession()?.accessToken).toBe('discordia-access');
  });

  it('retains proof only for an explicit password confirmation', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json(challenge))
      .mockResolvedValueOnce(json({ code: 'federated_link_required' }, 409))
      .mockResolvedValueOnce(
        json({ ...session, refresh_token: 'native-refresh' }),
      );
    const proof = vi.fn().mockResolvedValue('google-proof');
    const login = createGatewayGoogleLogin({
      apiBaseUrl: 'https://gateway.example',
      delivery: 'body',
      proofProvider: proof,
      fetch: fetcher,
    });
    const signal = new AbortController().signal;
    await expect(login({ signal })).rejects.toMatchObject({
      code: 'link_required',
    });
    expect(getActiveSession()).toBeUndefined();
    await login({ signal, linkPassword: 'explicit-confirmation' });
    expect(proof).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetcher.mock.calls[2][1].body).link_password).toBe(
      'explicit-confirmation',
    );
    expect(fetcher.mock.calls[2][1].credentials).toBeUndefined();
  });

  it('does not resend an uncertain completion', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json(challenge))
      .mockRejectedValueOnce(new TypeError('network'));
    const login = createGatewayGoogleLogin({
      apiBaseUrl: 'https://gateway.example',
      delivery: 'cookie',
      proofProvider: async () => 'proof',
      fetch: fetcher,
    });
    await expect(
      login({ signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: 'unavailable' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(getActiveSession()).toBeUndefined();
  });

  it('rejects ambiguous cookie refresh delivery', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json(challenge))
      .mockResolvedValueOnce(
        json({ ...session, refresh_token: 'must-not-leak' }),
      );
    const login = createGatewayGoogleLogin({
      apiBaseUrl: 'https://gateway.example',
      delivery: 'cookie',
      proofProvider: async () => 'proof',
      fetch: fetcher,
    });
    await expect(
      login({ signal: new AbortController().signal }),
    ).rejects.toBeInstanceOf(GoogleLoginError);
    expect(getActiveSession()).toBeUndefined();
  });

  it('closes the provider dialog when the wait for proof times out', async () => {
    vi.useFakeTimers();
    try {
      let dialog: AbortSignal | undefined;
      const login = createGatewayGoogleLogin({
        apiBaseUrl: 'https://gateway.example',
        delivery: 'cookie',
        proofProvider: (_nonce, signal) => {
          dialog = signal;
          return new Promise<string>(() => {});
        },
        fetch: vi.fn().mockResolvedValueOnce(json(challenge)),
      });
      const attempt = login({ signal: new AbortController().signal });
      const outcome = expect(attempt).rejects.toMatchObject({
        code: 'unavailable',
      });
      await vi.advanceTimersByTimeAsync(240_000);
      await outcome;
      expect(dialog?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores proof returned after its view is retired', async () => {
    const controller = new AbortController();
    const fetcher = vi.fn().mockResolvedValueOnce(json(challenge));
    const login = createGatewayGoogleLogin({
      apiBaseUrl: 'https://gateway.example',
      delivery: 'cookie',
      proofProvider: async () => {
        controller.abort();
        return 'late-proof';
      },
      fetch: fetcher,
    });
    await expect(login({ signal: controller.signal })).rejects.toMatchObject({
      code: 'cancelled',
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(getActiveSession()).toBeUndefined();
  });

  it('discards a pending link on cancellation before a new screen attempts login', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(json(challenge))
      .mockResolvedValueOnce(json({ code: 'federated_link_required' }, 409))
      .mockResolvedValueOnce(json(challenge))
      .mockResolvedValueOnce(json(session));
    const proof = vi.fn().mockResolvedValue('proof');
    const login = createGatewayGoogleLogin({
      apiBaseUrl: 'https://gateway.example',
      delivery: 'cookie',
      proofProvider: proof,
      fetch: fetcher,
    });
    const old = new AbortController();
    await expect(login({ signal: old.signal })).rejects.toMatchObject({
      code: 'link_required',
    });
    old.abort();
    await login({ signal: new AbortController().signal });
    expect(proof).toHaveBeenCalledTimes(2);
  });
});

it('retires a provider wait even when the native SDK never resolves', async () => {
  const controller = new AbortController();
  let started!: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  const fetcher = vi.fn().mockResolvedValueOnce(json(challenge));
  const login = createGatewayGoogleLogin({
    apiBaseUrl: 'https://gateway.example',
    delivery: 'body',
    fetch: fetcher,
    proofProvider: () => {
      started();
      return new Promise(() => {});
    },
  });
  const pending = login({ signal: controller.signal });
  await entered;
  controller.abort();
  await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('explains the local registration path for non-authoritative Google emails', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(json(challenge))
    .mockResolvedValueOnce(
      json({ code: 'federated_registration_required' }, 409),
    );
  const login = createGatewayGoogleLogin({
    apiBaseUrl: 'https://gateway.example',
    delivery: 'cookie',
    fetch: fetcher,
    proofProvider: async () => 'proof',
  });
  await expect(
    login({ signal: new AbortController().signal }),
  ).rejects.toMatchObject({ code: 'registration_required' });
  expect(getActiveSession()).toBeUndefined();
});
