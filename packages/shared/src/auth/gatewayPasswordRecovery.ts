import { AuthError, type AuthErrorCode } from './authError';
import type { PasswordRecoveryAdapter, PasswordResetInput } from './types';

const RECOVERY_REQUEST_PATH = '/api/v1/users/password-recovery-requests';
const PASSWORD_RESET_PATH = '/api/v1/users/password-resets';

type SafeError = Readonly<{ code: AuthErrorCode; message: string }>;

const REQUEST_ERRORS: Readonly<Record<number, SafeError>> = {
  429: {
    code: 'recovery_rate_limited',
    message: 'Hiciste demasiados intentos. Esperá un minuto y volvé a probar.',
  },
  503: {
    code: 'recovery_unavailable',
    message:
      'La recuperación no está disponible por el momento. Intentá más tarde.',
  },
};

const RESET_ERRORS: Readonly<Record<string, SafeError>> = {
  invalid_recovery_link: {
    code: 'invalid_recovery_link',
    message: 'El enlace de recuperación no es válido o ya venció.',
  },
  weak_password: {
    code: 'weak_password',
    message:
      'Usá al menos 8 caracteres, una mayúscula, una minúscula y un número.',
  },
  password_confirmation_mismatch: {
    code: 'password_confirmation_mismatch',
    message: 'Las contraseñas no coinciden.',
  },
};

function endpoint(apiBaseUrl: string, path: string): string {
  return `${apiBaseUrl.replace(/\/$/, '')}${path}`;
}

async function responseCode(response: Response): Promise<string | undefined> {
  try {
    const body: unknown = await response.json();
    if (
      typeof body === 'object' &&
      body !== null &&
      !Array.isArray(body) &&
      typeof (body as Record<string, unknown>).code === 'string'
    ) {
      return (body as Record<string, string>).code;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

async function postJson(
  fetchImplementation: typeof fetch,
  url: string,
  body: Record<string, string>,
  failure: SafeError,
): Promise<Response> {
  try {
    return await fetchImplementation(url, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new AuthError(failure.code, failure.message);
  }
}

async function requestPasswordRecovery(
  fetchImplementation: typeof fetch,
  url: string,
  email: string,
): Promise<void> {
  const fallback: SafeError = {
    code: 'recovery_failed',
    message: 'No pudimos enviar el enlace. Intentá nuevamente.',
  };
  const response = await postJson(
    fetchImplementation,
    url,
    { email: email.trim().toLowerCase() },
    fallback,
  );
  if (response.status === 202) return;

  if (
    response.status === 422 &&
    (await responseCode(response)) === 'invalid_email'
  ) {
    throw new AuthError(
      'invalid_email',
      'Ingresá un correo electrónico válido.',
    );
  }
  const mapped = REQUEST_ERRORS[response.status] ?? fallback;
  throw new AuthError(mapped.code, mapped.message);
}

async function resetPassword(
  fetchImplementation: typeof fetch,
  url: string,
  input: PasswordResetInput,
): Promise<void> {
  const fallback: SafeError = {
    code: 'password_reset_failed',
    message: 'No pudimos actualizar la contraseña. Intentá nuevamente.',
  };
  const response = await postJson(
    fetchImplementation,
    url,
    {
      reset_id: input.resetId,
      token: input.token,
      new_password: input.newPassword,
      new_password_confirmation: input.newPasswordConfirmation,
    },
    fallback,
  );
  if (response.status === 204) return;

  const code = await responseCode(response);
  const mapped = code ? RESET_ERRORS[code] : undefined;
  throw new AuthError(
    mapped?.code ?? fallback.code,
    mapped?.message ?? fallback.message,
  );
}

/**
 * Create the unauthenticated Gateway adapter for account recovery.
 *
 * Recovery proof remains only in memory and is sent exclusively in the reset body.
 * The adapter never creates a session: a successful reset returns the person to the
 * normal login flow so the new password is verified through the existing contract.
 */
export function createGatewayPasswordRecovery(
  apiBaseUrl: string,
  fetchImplementation: typeof fetch = globalThis.fetch,
): PasswordRecoveryAdapter {
  const requestUrl = endpoint(apiBaseUrl, RECOVERY_REQUEST_PATH);
  const resetUrl = endpoint(apiBaseUrl, PASSWORD_RESET_PATH);
  return {
    requestPasswordRecovery: (email) =>
      requestPasswordRecovery(fetchImplementation, requestUrl, email),
    resetPassword: (input) =>
      resetPassword(fetchImplementation, resetUrl, input),
  };
}
