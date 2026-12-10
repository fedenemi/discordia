import { getActiveSession } from './activeSession';
import {
  manualKeyFromProvisioningUri,
  TwoFactorError,
  type TotpConfirmation,
  type TotpEnrollment,
  type TwoFactorAdapter,
  type TwoFactorErrorCode,
  type TwoFactorState,
} from './twoFactor';

const TWO_FACTOR_PATH = '/api/v1/users/me/two-factor';
const TOTP_PATH = `${TWO_FACTOR_PATH}/totp`;
const TOTP_CONFIRMATION_PATH = `${TOTP_PATH}/confirmation`;

type Options = Readonly<{
  apiBaseUrl: string;
  fetch?: typeof fetch;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function unexpectedResponse(): TwoFactorError {
  return new TwoFactorError(
    'unexpected_response',
    'El servidor devolvió una respuesta 2FA inesperada.',
  );
}

const ERROR_MESSAGES: Readonly<Record<string, [TwoFactorErrorCode, string]>> = {
  invalid_current_password: [
    'invalid_password',
    'La contraseña actual es incorrecta.',
  ],
  invalid_two_factor_code: [
    'invalid_code',
    'El código es incorrecto o venció.',
  ],
  two_factor_already_enabled: [
    'already_enabled',
    'La autenticación en dos pasos ya está activa.',
  ],
  two_factor_not_enabled: [
    'not_enabled',
    'La autenticación en dos pasos ya está desactivada.',
  ],
  two_factor_setup_unavailable: [
    'setup_unavailable',
    'La configuración venció. Iniciá una nueva.',
  ],
  two_factor_unavailable: [
    'unavailable',
    'La autenticación en dos pasos no está disponible ahora.',
  ],
};

async function readError(response: Response): Promise<TwoFactorError> {
  if (response.status === 401) {
    try {
      const body: unknown = await response.json();
      if (isRecord(body) && typeof body.code === 'string') {
        const known = ERROR_MESSAGES[body.code];
        if (known) return new TwoFactorError(...known);
      }
    } catch {
      // Fall through to the safe session error below.
    }
    return new TwoFactorError(
      'session_expired',
      'Tu sesión venció. Volvé a iniciar sesión.',
    );
  }
  if (response.status === 409 || response.status === 503) {
    try {
      const body: unknown = await response.json();
      if (isRecord(body) && typeof body.code === 'string') {
        const known = ERROR_MESSAGES[body.code];
        if (known) return new TwoFactorError(...known);
      }
    } catch {
      // The status still has a neutral mapping below.
    }
  }
  if (response.status === 422) {
    return new TwoFactorError(
      'invalid_request',
      'Los datos enviados no son válidos.',
    );
  }
  if (response.status >= 500) {
    return new TwoFactorError(
      'request_uncertain',
      'No pudimos confirmar el resultado. Actualizá el estado antes de intentar otra vez.',
    );
  }
  return unexpectedResponse();
}

function parseState(value: unknown): TwoFactorState {
  if (
    !isRecord(value) ||
    typeof value.enabled !== 'boolean' ||
    (value.confirmed_at !== null && !isTimestamp(value.confirmed_at)) ||
    (value.enabled && !isTimestamp(value.confirmed_at))
  ) {
    throw unexpectedResponse();
  }
  return {
    enabled: value.enabled,
    ...(isTimestamp(value.confirmed_at)
      ? { confirmedAt: value.confirmed_at }
      : {}),
  };
}

function parseEnrollment(value: unknown): TotpEnrollment {
  if (
    !isRecord(value) ||
    typeof value.provisioning_uri !== 'string' ||
    !isTimestamp(value.expires_at)
  ) {
    throw unexpectedResponse();
  }
  return {
    provisioningUri: value.provisioning_uri,
    manualKey: manualKeyFromProvisioningUri(value.provisioning_uri),
    expiresAt: value.expires_at,
  };
}

function parseConfirmation(value: unknown): TotpConfirmation {
  if (
    !isRecord(value) ||
    !Array.isArray(value.recovery_codes) ||
    value.recovery_codes.length === 0 ||
    !value.recovery_codes.every(
      (code) =>
        typeof code === 'string' && code.length > 0 && code.length <= 64,
    ) ||
    !isTimestamp(value.confirmed_at)
  ) {
    throw unexpectedResponse();
  }
  return {
    recoveryCodes: value.recovery_codes,
    confirmedAt: value.confirmed_at,
  };
}

/**
 * Consume only the protected Users 2FA management contract through Gateway.
 * Mutations are sent once and uncertain results remain uncertain; callers must
 * refresh authoritative state instead of replaying a secret-bearing request.
 */
export function createGatewayTwoFactorAdapter({
  apiBaseUrl,
  fetch: fetchImplementation = globalThis.fetch,
}: Options): TwoFactorAdapter {
  const baseUrl = apiBaseUrl.replace(/\/$/, '');

  async function request(path: string, init: RequestInit): Promise<Response> {
    const accessToken = getActiveSession()?.accessToken;
    if (!accessToken) {
      throw new TwoFactorError(
        'session_expired',
        'Necesitás una sesión activa para administrar 2FA.',
      );
    }
    try {
      return await fetchImplementation(`${baseUrl}${path}`, {
        ...init,
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
          ...init.headers,
        },
      });
    } catch {
      throw new TwoFactorError(
        init.method === 'GET' ? 'unavailable' : 'request_uncertain',
        init.method === 'GET'
          ? 'No pudimos consultar el estado de 2FA.'
          : 'No pudimos confirmar el resultado. Actualizá el estado antes de intentar otra vez.',
      );
    }
  }

  return {
    async read(signal) {
      const response = await request(TWO_FACTOR_PATH, {
        method: 'GET',
        signal,
      });
      if (response.status !== 200) throw await readError(response);
      try {
        return parseState(await response.json());
      } catch (error) {
        if (error instanceof TwoFactorError) throw error;
        throw unexpectedResponse();
      }
    },
    async start(signal) {
      const response = await request(TOTP_PATH, { method: 'POST', signal });
      if (response.status !== 201) throw await readError(response);
      try {
        return parseEnrollment(await response.json());
      } catch (error) {
        if (error instanceof TwoFactorError) throw error;
        throw unexpectedResponse();
      }
    },
    async confirm(code, signal) {
      const response = await request(TOTP_CONFIRMATION_PATH, {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      if (response.status !== 200) throw await readError(response);
      try {
        return parseConfirmation(await response.json());
      } catch (error) {
        if (error instanceof TwoFactorError) throw error;
        throw unexpectedResponse();
      }
    },
    async disable(password, signal) {
      const response = await request(TWO_FACTOR_PATH, {
        method: 'DELETE',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      if (response.status !== 204) throw await readError(response);
    },
  };
}
