import type {
  LoginInput,
  RegisterInput,
  TwoFactorVerificationInput,
} from './types';

const REGISTRATION_PATH = '/api/v1/users';
const SESSION_PATH = '/api/v1/users/sessions';
const TWO_FACTOR_SESSION_PATH = `${SESSION_PATH}/two-factor`;
const CURRENT_SESSION_PATH = `${SESSION_PATH}/current`;

export type SessionIdentity = Readonly<{
  userId: string;
  sessionId: string;
  isStaff: boolean;
}>;

export type RefreshTokenDelivery = 'cookie' | 'body';

export type AuthenticatedSession = Readonly<{
  refreshToken?: string;
  accessToken: string;
  tokenType: 'Bearer';
  accessTokenExpiresAt: string;
  sessionExpiresAt: string;
  identity: SessionIdentity;
}>;

export type GatewayTwoFactorChallenge = Readonly<{
  kind: 'two_factor_required';
  challenge: string;
  expiresAt: string;
}>;

export type PasswordSessionResult =
  AuthenticatedSession | GatewayTwoFactorChallenge;

export type GatewaySessionErrorCode =
  | 'invalid_credentials'
  | 'invalid_request'
  | 'email_in_use'
  | 'invalid_email'
  | 'weak_password'
  | 'invalid_display_name'
  | 'registration_uncertain'
  | 'too_many_attempts'
  | 'invalid_two_factor_challenge'
  | 'invalid_two_factor_code'
  | 'two_factor_attempts_exceeded'
  | 'two_factor_unavailable'
  | 'unexpected_response'
  | 'network_error';

export class GatewaySessionError extends Error {
  constructor(
    public readonly code: GatewaySessionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'GatewaySessionError';
  }
}

export type GatewaySessionClient = Readonly<{
  registerAccount(input: RegisterInput): Promise<AuthenticatedSession>;
  createSession(input: LoginInput): Promise<AuthenticatedSession>;
  beginPasswordSession(input: LoginInput): Promise<PasswordSessionResult>;
  completeTwoFactorSession(
    challenge: string,
    input: TwoFactorVerificationInput,
  ): Promise<AuthenticatedSession>;
  refreshSession(refreshToken?: string): Promise<AuthenticatedSession>;
  revokeCurrentSession(refreshToken?: string): Promise<void>;
}>;

type GatewaySessionClientOptions = Readonly<{
  apiBaseUrl: string;
  refreshTokenDelivery: RefreshTokenDelivery;
  fetch?: typeof fetch;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

export function isGatewayTwoFactorChallenge(
  result: PasswordSessionResult,
): result is GatewayTwoFactorChallenge {
  return 'kind' in result && result.kind === 'two_factor_required';
}

export function parseGatewaySession(
  value: unknown,
  delivery: RefreshTokenDelivery,
): AuthenticatedSession {
  if (!isRecord(value) || !isRecord(value.identity)) {
    throw unexpectedResponse();
  }

  const identity = value.identity;
  if (
    typeof value.access_token !== 'string' ||
    value.access_token.length === 0 ||
    value.token_type !== 'Bearer' ||
    typeof value.access_token_expires_at !== 'string' ||
    typeof value.session_expires_at !== 'string' ||
    typeof identity.user_id !== 'string' ||
    typeof identity.session_id !== 'string' ||
    typeof identity.is_staff !== 'boolean' ||
    (delivery === 'cookie'
      ? value.refresh_token !== undefined
      : typeof value.refresh_token !== 'string' ||
        value.refresh_token.length === 0)
  ) {
    throw unexpectedResponse();
  }

  return {
    ...(delivery === 'body'
      ? { refreshToken: value.refresh_token as string }
      : {}),
    accessToken: value.access_token,
    tokenType: value.token_type,
    accessTokenExpiresAt: value.access_token_expires_at,
    sessionExpiresAt: value.session_expires_at,
    identity: {
      userId: identity.user_id,
      sessionId: identity.session_id,
      isStaff: identity.is_staff,
    },
  };
}

function unexpectedResponse(): GatewaySessionError {
  return new GatewaySessionError(
    'unexpected_response',
    'El servidor devolvió una respuesta inesperada.',
  );
}

function registrationUncertain(): GatewaySessionError {
  return new GatewaySessionError(
    'registration_uncertain',
    'No pudimos confirmar la creación de la cuenta.',
  );
}

async function readSession(
  response: Response,
  delivery: RefreshTokenDelivery,
  successStatus = 201,
): Promise<AuthenticatedSession> {
  if (response.status === 401) {
    throw new GatewaySessionError(
      'invalid_credentials',
      'El correo o la contraseña son incorrectos.',
    );
  }
  if (response.status === 422) {
    throw new GatewaySessionError(
      'invalid_request',
      'Los datos enviados no son válidos.',
    );
  }
  if (response.status !== successStatus) throw unexpectedResponse();

  try {
    return parseGatewaySession(await response.json(), delivery);
  } catch (error) {
    if (error instanceof GatewaySessionError) throw error;
    throw unexpectedResponse();
  }
}

function parseTwoFactorChallenge(value: unknown): GatewayTwoFactorChallenge {
  if (
    !isRecord(value) ||
    value.two_factor_required !== true ||
    typeof value.challenge !== 'string' ||
    value.challenge.length === 0 ||
    value.challenge.length > 128 ||
    !isTimestamp(value.expires_at) ||
    value.access_token !== undefined ||
    value.refresh_token !== undefined
  ) {
    throw unexpectedResponse();
  }
  return {
    kind: 'two_factor_required',
    challenge: value.challenge,
    expiresAt: value.expires_at,
  };
}

async function readPasswordSession(
  response: Response,
  delivery: RefreshTokenDelivery,
): Promise<PasswordSessionResult> {
  if (response.status === 201) return readSession(response, delivery);
  if (response.status === 202) {
    try {
      return parseTwoFactorChallenge(await response.json());
    } catch (error) {
      if (error instanceof GatewaySessionError) throw error;
      throw unexpectedResponse();
    }
  }
  if (response.status === 401) {
    throw new GatewaySessionError(
      'invalid_credentials',
      'El correo o la contraseña son incorrectos.',
    );
  }
  if (response.status === 422) {
    throw new GatewaySessionError(
      'invalid_request',
      'Los datos enviados no son válidos.',
    );
  }
  if (response.status === 429) {
    // Gateway limits password logins per client address and answers without a
    // Users error code. Naming the wait keeps a throttled user from reading the
    // generic "unexpected response" as a broken login.
    throw new GatewaySessionError(
      'too_many_attempts',
      'Hiciste demasiados intentos. Esperá un minuto y volvé a probar.',
    );
  }
  throw unexpectedResponse();
}

const REGISTRATION_ERROR_CODES = [
  'email_in_use',
  'invalid_email',
  'weak_password',
  'invalid_display_name',
  'invalid_request',
] as const;

async function readRegistrationSession(
  response: Response,
  delivery: RefreshTokenDelivery,
): Promise<AuthenticatedSession> {
  if (response.status === 201) return readSession(response, delivery);
  if (response.status === 409 || response.status === 422) {
    try {
      const body: unknown = await response.json();
      if (isRecord(body) && typeof body.code === 'string') {
        const code = REGISTRATION_ERROR_CODES.find(
          (candidate) => candidate === body.code,
        );
        if (code) throw new GatewaySessionError(code, code);
      }
    } catch (error) {
      if (error instanceof GatewaySessionError) throw error;
    }
  }
  throw unexpectedResponse();
}

async function requestSession(
  fetchImplementation: typeof fetch,
  sessionUrl: string,
  refreshTokenDelivery: RefreshTokenDelivery,
  input: LoginInput,
): Promise<AuthenticatedSession> {
  const result = await requestPasswordSession(
    fetchImplementation,
    sessionUrl,
    refreshTokenDelivery,
    input,
  );
  if (isGatewayTwoFactorChallenge(result)) throw unexpectedResponse();
  return result;
}

async function requestPasswordSession(
  fetchImplementation: typeof fetch,
  sessionUrl: string,
  refreshTokenDelivery: RefreshTokenDelivery,
  input: LoginInput,
): Promise<PasswordSessionResult> {
  let response: Response;
  try {
    response = await fetchImplementation(sessionUrl, {
      method: 'POST',
      ...(refreshTokenDelivery === 'cookie'
        ? { credentials: 'include' as const }
        : {}),
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: input.email,
        password: input.password,
        refresh_token_delivery: refreshTokenDelivery,
      }),
    });
  } catch {
    throw new GatewaySessionError(
      'network_error',
      'No pudimos comunicarnos con el servidor.',
    );
  }

  return readPasswordSession(response, refreshTokenDelivery);
}

async function responseErrorCode(
  response: Response,
): Promise<string | undefined> {
  try {
    const body: unknown = await response.json();
    return isRecord(body) && typeof body.code === 'string'
      ? body.code
      : undefined;
  } catch {
    return undefined;
  }
}

async function readTwoFactorSession(
  response: Response,
  delivery: RefreshTokenDelivery,
): Promise<AuthenticatedSession> {
  if (response.status === 201) return readSession(response, delivery);
  const code = await responseErrorCode(response);
  if (response.status === 401 && code === 'invalid_two_factor_code') {
    throw new GatewaySessionError(
      'invalid_two_factor_code',
      'El código es incorrecto o venció.',
    );
  }
  if (response.status === 401 && code === 'invalid_two_factor_challenge') {
    throw new GatewaySessionError(
      'invalid_two_factor_challenge',
      'El desafío venció. Iniciá sesión nuevamente.',
    );
  }
  if (response.status === 429 && code === 'two_factor_attempts_exceeded') {
    throw new GatewaySessionError(
      'two_factor_attempts_exceeded',
      'Se agotaron los intentos. Iniciá sesión nuevamente.',
    );
  }
  if (response.status === 422) {
    throw new GatewaySessionError(
      'invalid_request',
      'El código enviado no es válido.',
    );
  }
  if (response.status >= 500 || code === 'two_factor_unavailable') {
    throw new GatewaySessionError(
      'two_factor_unavailable',
      'No pudimos confirmar el acceso. Iniciá sesión nuevamente.',
    );
  }
  throw unexpectedResponse();
}

/**
 * Recovers only the uncertain outcome that a Gateway 504 can represent after
 * Users committed registration. It never repeats the registration request,
 * because replaying a mutation could create or report a conflicting account.
 *
 * A recovered result is accepted only when a single new login returns a fully
 * valid session through the requested credential-delivery mode. This cannot
 * recover the original session: its credentials were lost with the timed-out
 * response and were never delivered to the client.
 */
async function recoverRegistrationAfterGatewayTimeout(
  registrationResponse: Response,
  input: RegisterInput,
  fetchImplementation: typeof fetch,
  sessionUrl: string,
  refreshTokenDelivery: RefreshTokenDelivery,
): Promise<AuthenticatedSession> {
  if (registrationResponse.status !== 504) {
    return readRegistrationSession(registrationResponse, refreshTokenDelivery);
  }

  try {
    return await requestSession(
      fetchImplementation,
      sessionUrl,
      refreshTokenDelivery,
      input,
    );
  } catch {
    throw registrationUncertain();
  }
}

export function createGatewaySessionClient({
  apiBaseUrl,
  refreshTokenDelivery,
  fetch: fetchImplementation = globalThis.fetch,
}: GatewaySessionClientOptions): GatewaySessionClient {
  const sessionUrl = `${apiBaseUrl.replace(/\/$/, '')}${SESSION_PATH}`;
  const registrationUrl = `${apiBaseUrl.replace(/\/$/, '')}${REGISTRATION_PATH}`;
  const refreshSessionUrl = `${sessionUrl}/refresh`;
  const twoFactorSessionUrl = `${apiBaseUrl.replace(/\/$/, '')}${TWO_FACTOR_SESSION_PATH}`;
  const currentSessionUrl = `${apiBaseUrl.replace(/\/$/, '')}${CURRENT_SESSION_PATH}`;

  return {
    async registerAccount(input) {
      let response: Response;
      try {
        response = await fetchImplementation(registrationUrl, {
          method: 'POST',
          ...(refreshTokenDelivery === 'cookie'
            ? { credentials: 'include' as const }
            : {}),
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            display_name: input.username,
            email: input.email,
            password: input.password,
            refresh_token_delivery: refreshTokenDelivery,
          }),
        });
      } catch {
        throw new GatewaySessionError(
          'network_error',
          'No pudimos comunicarnos con el servidor.',
        );
      }

      return recoverRegistrationAfterGatewayTimeout(
        response,
        input,
        fetchImplementation,
        sessionUrl,
        refreshTokenDelivery,
      );
    },
    async createSession(input) {
      return requestSession(
        fetchImplementation,
        sessionUrl,
        refreshTokenDelivery,
        input,
      );
    },
    async beginPasswordSession(input) {
      return requestPasswordSession(
        fetchImplementation,
        sessionUrl,
        refreshTokenDelivery,
        input,
      );
    },
    async completeTwoFactorSession(challenge, input) {
      let response: Response;
      try {
        response = await fetchImplementation(twoFactorSessionUrl, {
          method: 'POST',
          ...(refreshTokenDelivery === 'cookie'
            ? { credentials: 'include' as const }
            : {}),
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            challenge,
            ...(input.method === 'totp'
              ? { totp_code: input.code }
              : { recovery_code: input.code.trim() }),
          }),
        });
      } catch {
        throw new GatewaySessionError(
          'two_factor_unavailable',
          'No pudimos confirmar el acceso. Iniciá sesión nuevamente.',
        );
      }
      return readTwoFactorSession(response, refreshTokenDelivery);
    },
    async refreshSession(refreshToken) {
      let response: Response;
      try {
        response = await fetchImplementation(refreshSessionUrl, {
          method: 'POST',
          ...(refreshTokenDelivery === 'cookie'
            ? { credentials: 'include' as const }
            : {}),
          headers: {
            Accept: 'application/json',
            ...(refreshTokenDelivery === 'body'
              ? { 'Content-Type': 'application/json' }
              : {}),
          },
          ...(refreshTokenDelivery === 'body'
            ? { body: JSON.stringify({ refresh_token: refreshToken }) }
            : {}),
        });
      } catch {
        throw new GatewaySessionError(
          'network_error',
          'No pudimos comunicarnos con el servidor.',
        );
      }

      return readSession(response, refreshTokenDelivery, 200);
    },
    async revokeCurrentSession(refreshToken) {
      let response: Response;
      try {
        response = await fetchImplementation(currentSessionUrl, {
          method: 'DELETE',
          ...(refreshTokenDelivery === 'cookie'
            ? { credentials: 'include' as const }
            : {}),
          headers: {
            Accept: 'application/json',
            ...(refreshTokenDelivery === 'body'
              ? { 'Content-Type': 'application/json' }
              : {}),
          },
          ...(refreshTokenDelivery === 'body'
            ? { body: JSON.stringify({ refresh_token: refreshToken }) }
            : {}),
        });
      } catch {
        throw new GatewaySessionError(
          'network_error',
          'No pudimos comunicarnos con el servidor.',
        );
      }

      if (response.status !== 204) throw unexpectedResponse();
    },
  };
}
