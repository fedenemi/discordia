import { setActiveSession } from './activeSession';
import {
  parseGatewaySession,
  type AuthenticatedSession,
  type RefreshTokenDelivery,
} from './gatewaySessionClient';
import type { AuthenticatedUser } from './types';

export type GoogleLoginErrorCode =
  | 'cancelled'
  | 'link_required'
  | 'registration_required'
  | 'failed'
  | 'unavailable';
export class GoogleLoginError extends Error {
  constructor(public readonly code: GoogleLoginErrorCode) {
    super(
      code === 'registration_required'
        ? 'Para este correo, registrate con correo y contraseña y después vinculá Google.'
        : code === 'link_required'
          ? 'Confirmá tu contraseña de Discordia para vincular esta cuenta.'
          : code === 'cancelled'
            ? 'Ingreso con Google cancelado.'
            : 'No pudimos ingresar con Google. Podés usar correo y contraseña o recuperar tu acceso.',
    );
    this.name = 'GoogleLoginError';
  }
}

/** Platform sign-in UI returns only Google's proof, never trusted account data. */
export type GoogleProofProvider = (
  nonce: string,
  signal: AbortSignal,
) => Promise<string>;
export type GoogleLoginHandler = (
  input: Readonly<{
    signal: AbortSignal;
    linkPassword?: string;
  }>,
) => Promise<AuthenticatedUser>;

type Proof = { challenge: string; idToken: string; expiresAt: number };
type Options = {
  apiBaseUrl: string;
  delivery: RefreshTokenDelivery;
  proofProvider: GoogleProofProvider;
  fetch?: typeof fetch;
  activate?: (
    session: AuthenticatedSession,
    user: AuthenticatedUser,
    signal: AbortSignal,
  ) => Promise<AuthenticatedUser>;
};

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Bound transport waits independently of time spent choosing a Google account. */
async function post(
  fetcher: typeof fetch,
  url: string,
  body: unknown,
  signal: AbortSignal,
  delivery: RefreshTokenDelivery,
): Promise<{ status: number; body: unknown }> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, 8000);
  try {
    if (signal.aborted) throw new GoogleLoginError('cancelled');
    const response = await fetcher(url, {
      method: 'POST',
      signal: controller.signal,
      ...(delivery === 'cookie' ? { credentials: 'include' as const } : {}),
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  } catch {
    throw new GoogleLoginError(signal.aborted ? 'cancelled' : 'unavailable');
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
  }
}

/**
 * Native provider UIs may outlive their view; retire the wait even if the SDK
 * cannot cancel. The provider gets its own signal, aborted on cancellation and
 * on the timeout alike, so a platform dialog closes with the attempt instead of
 * staying on screen offering a sign-in whose result would be discarded.
 */
function obtainProviderProof(
  provider: GoogleProofProvider,
  nonce: string,
  signal: AbortSignal,
) {
  const retired = new AbortController();
  let cleanup = () => {};
  const result = new Promise<string>((resolve, reject) => {
    const abort = () => {
      retired.abort();
      reject(new GoogleLoginError('cancelled'));
    };
    const timeout = setTimeout(() => {
      retired.abort();
      reject(new GoogleLoginError('unavailable'));
    }, 240_000);
    signal.addEventListener('abort', abort, { once: true });
    cleanup = () => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
    };
    if (signal.aborted) {
      abort();
      return;
    }
    Promise.resolve()
      .then(() => provider(nonce, retired.signal))
      .then(resolve, reject);
  });
  return result.finally(cleanup);
}

/** A malformed success must not activate a partial identity or ambiguous refresh channel. */
function parseResult(value: unknown, delivery: RefreshTokenDelivery) {
  const session = parseGatewaySession(value, delivery);
  if (
    !record(value) ||
    !record(value.user) ||
    typeof value.user.email !== 'string' ||
    !value.user.email ||
    typeof value.user.display_name !== 'string' ||
    !value.user.display_name
  )
    throw new GoogleLoginError('failed');
  return {
    session,
    user: { email: value.user.email, displayName: value.user.display_name },
  };
}

/**
 * Keep one pending Google proof in memory only while a first link needs a password.
 * Success consumes its server challenge. Cancellation, expiry and other failures
 * discard the proof; an uncertain POST is never automatically resent. Platform
 * adapters only obtain proof; Users decides identity, linking and account status.
 */
class GoogleSessionExchange {
  private pending: Proof | undefined;
  private busy = false;
  private readonly url: string;
  private readonly fetcher: typeof fetch;
  private readonly activate: NonNullable<Options['activate']>;

  constructor(private readonly options: Options) {
    this.url = `${options.apiBaseUrl.replace(/\/$/, '')}/api/v1/users/sessions/federated/google`;
    this.fetcher = options.fetch ?? globalThis.fetch;
    this.activate =
      options.activate ??
      (async (session, user) => {
        setActiveSession(session);
        return user;
      });
  }

  async obtainProof(signal: AbortSignal): Promise<Proof> {
    const response = await post(
      this.fetcher,
      `${this.url}/challenges`,
      {},
      signal,
      this.options.delivery,
    );
    if (response.status !== 201) throw new GoogleLoginError('unavailable');
    const value = response.body;
    if (
      !record(value) ||
      typeof value.challenge !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(value.challenge) ||
      typeof value.nonce !== 'string' ||
      !/^[a-f0-9]{64}$/.test(value.nonce)
    )
      throw new GoogleLoginError('failed');
    const expiresAt = Date.now() + 300_000;
    const idToken = await obtainProviderProof(
      this.options.proofProvider,
      value.nonce,
      signal,
    );
    if (signal.aborted) throw new GoogleLoginError('cancelled');
    const proof = { challenge: value.challenge, idToken, expiresAt };
    signal.addEventListener(
      'abort',
      () => {
        if (this.pending === proof) this.pending = undefined;
      },
      { once: true },
    );
    return proof;
  }

  async complete(proof: Proof, signal: AbortSignal, linkPassword?: string) {
    const response = await post(
      this.fetcher,
      this.url,
      {
        challenge: proof.challenge,
        id_token: proof.idToken,
        refresh_token_delivery: this.options.delivery,
        ...(linkPassword ? { link_password: linkPassword } : {}),
      },
      signal,
      this.options.delivery,
    );
    if (response.status === 409) {
      const error = response.body;
      if (record(error) && error.code === 'federated_registration_required')
        throw new GoogleLoginError('registration_required');
      if (record(error) && error.code === 'federated_link_required')
        throw new GoogleLoginError('link_required');
    }
    if (response.status !== 201)
      throw new GoogleLoginError(
        response.status === 503 ? 'unavailable' : 'failed',
      );
    return parseResult(response.body, this.options.delivery);
  }

  async login({ signal, linkPassword }: Parameters<GoogleLoginHandler>[0]) {
    if (this.busy) throw new GoogleLoginError('failed');
    this.busy = true;
    try {
      if (!this.pending || this.pending.expiresAt <= Date.now())
        this.pending = await this.obtainProof(signal);
      const { session, user } = await this.complete(
        this.pending,
        signal,
        linkPassword,
      );
      if (signal.aborted) throw new GoogleLoginError('cancelled');
      this.pending = undefined;
      return await this.activate(session, user, signal);
    } catch (error) {
      if (
        !(error instanceof GoogleLoginError) ||
        error.code !== 'link_required'
      )
        this.pending = undefined;
      if (signal.aborted) {
        this.pending = undefined;
        throw new GoogleLoginError('cancelled');
      }
      throw error instanceof GoogleLoginError
        ? error
        : new GoogleLoginError('failed');
    } finally {
      this.busy = false;
    }
  }
}

/** Compose one exchange owner per login view boundary; its pending proof is never persisted. */
export function createGatewayGoogleLogin(options: Options): GoogleLoginHandler {
  const exchange = new GoogleSessionExchange(options);
  return exchange.login.bind(exchange);
}
