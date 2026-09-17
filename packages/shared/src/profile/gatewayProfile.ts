import { getActiveSession } from '../auth/activeSession';
import type { OwnProfile, ProfileReader } from './profile';

const OWN_PROFILE_PATH = '/api/v1/users/me/profile';

export type GatewayProfileErrorCode =
  'missing_session' | 'unauthorized' | 'unexpected_response' | 'network_error';

export class GatewayProfileError extends Error {
  constructor(
    public readonly code: GatewayProfileErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'GatewayProfileError';
  }
}

type GatewayProfileOptions = Readonly<{
  fetch?: typeof fetch;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unexpectedResponse(): GatewayProfileError {
  return new GatewayProfileError(
    'unexpected_response',
    'El servidor devolvió una respuesta inesperada.',
  );
}

function parseProfile(value: unknown): OwnProfile {
  if (
    !isRecord(value) ||
    typeof value.name !== 'string' ||
    (value.avatar !== null && typeof value.avatar !== 'string') ||
    typeof value.description !== 'string' ||
    typeof value.registered_at !== 'string'
  ) {
    throw unexpectedResponse();
  }

  return {
    displayName: value.name,
    avatarUrl: value.avatar,
    description: value.description,
    registeredAt: value.registered_at,
  };
}

/** Read the authenticated user's authoritative profile through the Gateway. */
export function createGatewayProfileReader(
  apiBaseUrl: string,
  { fetch: fetchImplementation = globalThis.fetch }: GatewayProfileOptions = {},
): ProfileReader {
  const profileUrl = `${apiBaseUrl.replace(/\/$/, '')}${OWN_PROFILE_PATH}`;

  return async () => {
    const accessToken = getActiveSession()?.accessToken;
    if (!accessToken) {
      throw new GatewayProfileError(
        'missing_session',
        'No hay una sesión activa para consultar el perfil.',
      );
    }

    let response: Response;
    try {
      response = await fetchImplementation(profileUrl, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
      });
    } catch {
      throw new GatewayProfileError(
        'network_error',
        'No pudimos comunicarnos con el servidor.',
      );
    }

    if (response.status === 401) {
      throw new GatewayProfileError(
        'unauthorized',
        'La sesión no permite consultar el perfil.',
      );
    }
    if (response.status !== 200) throw unexpectedResponse();

    try {
      return parseProfile(await response.json());
    } catch (error) {
      if (error instanceof GatewayProfileError) throw error;
      throw unexpectedResponse();
    }
  };
}
