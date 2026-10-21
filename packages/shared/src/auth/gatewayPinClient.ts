import { getActiveSession } from './activeSession';
import {
  parseAuthenticatedSession,
  type AuthenticatedSession,
} from './gatewaySessionClient';
import {
  isValidDeviceCredential,
  PinAccessError,
  type PinEnrollment,
} from './pin';

const PIN_ENROLLMENT_PATH = '/api/v1/users/me/pin-credentials';
const PIN_SESSION_PATH = '/api/v1/users/sessions/pin';

export type GatewayPinClient = Readonly<{
  enroll(pin: string): Promise<PinEnrollment>;
  createSession(
    deviceCredential: string,
    pin: string,
  ): Promise<AuthenticatedSession>;
}>;

type GatewayPinClientOptions = Readonly<{
  apiBaseUrl: string;
  fetch?: typeof fetch;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

function unexpectedResponse(): PinAccessError {
  return new PinAccessError(
    'unexpected_response',
    'El servidor devolvió una respuesta inesperada.',
  );
}

function uncertainRequest(message: string): PinAccessError {
  return new PinAccessError('request_uncertain', message);
}

async function readEnrollment(response: Response): Promise<PinEnrollment> {
  if (response.status === 401) {
    throw new PinAccessError(
      'enrollment_unavailable',
      'La sesión actual no permite configurar el acceso por PIN.',
    );
  }
  if (response.status === 422) {
    throw new PinAccessError('invalid_request', 'El PIN enviado no es válido.');
  }
  if (response.status !== 201) {
    if (response.status >= 500) {
      throw uncertainRequest(
        'No pudimos confirmar si el PIN quedó configurado. Intentá configurarlo nuevamente más tarde.',
      );
    }
    throw unexpectedResponse();
  }

  try {
    const body: unknown = await response.json();
    if (
      !isRecord(body) ||
      typeof body.device_credential !== 'string' ||
      !isValidDeviceCredential(body.device_credential) ||
      !isTimestamp(body.created_at)
    ) {
      throw unexpectedResponse();
    }
    return {
      deviceCredential: body.device_credential,
      createdAt: body.created_at,
    };
  } catch (error) {
    if (error instanceof PinAccessError) throw error;
    throw unexpectedResponse();
  }
}

async function readPinSession(
  response: Response,
): Promise<AuthenticatedSession> {
  if (response.status === 401) {
    throw new PinAccessError(
      'invalid_pin_credentials',
      'El PIN es incorrecto o este acceso ya no está disponible.',
    );
  }
  if (response.status === 423) {
    try {
      const body: unknown = await response.json();
      if (
        !isRecord(body) ||
        body.code !== 'pin_temporarily_locked' ||
        !isTimestamp(body.retry_at)
      ) {
        throw unexpectedResponse();
      }
      throw new PinAccessError(
        'pin_temporarily_locked',
        'El acceso por PIN está bloqueado temporalmente. Ingresá con correo y contraseña.',
        body.retry_at,
      );
    } catch (error) {
      if (error instanceof PinAccessError) throw error;
      throw unexpectedResponse();
    }
  }
  if (response.status === 422) {
    throw new PinAccessError(
      'invalid_request',
      'Los datos del PIN no son válidos.',
    );
  }
  if (response.status === 429) {
    throw new PinAccessError(
      'rate_limited',
      'Hay demasiados intentos desde esta red. Ingresá con correo y contraseña.',
    );
  }
  if (response.status !== 201) {
    if (response.status >= 500) {
      throw uncertainRequest(
        'No pudimos confirmar el inicio de sesión. Ingresá con correo y contraseña.',
      );
    }
    throw unexpectedResponse();
  }

  try {
    return parseAuthenticatedSession(await response.json(), 'body');
  } catch {
    throw unexpectedResponse();
  }
}

/**
 * Call only the two Users-owned PIN contracts through Gateway. Enrollment uses
 * the current in-memory access token; PIN login sends neither that token nor an
 * account email. Network failures remain uncertain because either mutation may
 * have reached Users, so this adapter never retries them automatically.
 */
export function createGatewayPinClient({
  apiBaseUrl,
  fetch: fetchImplementation = globalThis.fetch,
}: GatewayPinClientOptions): GatewayPinClient {
  const baseUrl = apiBaseUrl.replace(/\/$/, '');
  return {
    async enroll(pin) {
      const accessToken = getActiveSession()?.accessToken;
      if (!accessToken) {
        throw new PinAccessError(
          'enrollment_unavailable',
          'Necesitás una sesión activa para configurar el acceso por PIN.',
        );
      }

      let response: Response;
      try {
        response = await fetchImplementation(
          `${baseUrl}${PIN_ENROLLMENT_PATH}`,
          {
            method: 'POST',
            headers: {
              Accept: 'application/json',
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ pin }),
          },
        );
      } catch {
        throw uncertainRequest(
          'No pudimos confirmar si el PIN quedó configurado. Intentá configurarlo nuevamente más tarde.',
        );
      }
      return readEnrollment(response);
    },
    async createSession(deviceCredential, pin) {
      let response: Response;
      try {
        response = await fetchImplementation(`${baseUrl}${PIN_SESSION_PATH}`, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ device_credential: deviceCredential, pin }),
        });
      } catch {
        throw uncertainRequest(
          'No pudimos confirmar el inicio de sesión. Ingresá con correo y contraseña.',
        );
      }
      return readPinSession(response);
    },
  };
}
