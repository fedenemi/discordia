import { isValidProfileStatus } from './profile';
import { isActivityPreference } from '../presence/protocol';
import { getActiveSession } from '../auth/activeSession';
import type {
  OwnProfile,
  ProfileAvatarUpload,
  ProfileReader,
  ProfileUpdater,
  ProfileUpdateInput,
} from './profile';

const OWN_PROFILE_PATH = '/api/v1/users/me/profile';

export type GatewayProfileErrorCode =
  | 'missing_session'
  | 'unauthorized'
  | 'invalid_profile'
  | 'avatar_unavailable'
  | 'unexpected_response'
  | 'network_error';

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
  appendAvatar?: (form: FormData, avatar: ProfileAvatarUpload) => void;
}>;

function appendBrowserAvatar(
  form: FormData,
  avatar: ProfileAvatarUpload,
): void {
  if (!('data' in avatar)) {
    throw new GatewayProfileError(
      'invalid_profile',
      'No pudimos preparar la imagen seleccionada.',
    );
  }

  form.append('avatar', avatar.data, avatar.fileName);
}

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
    (value.custom_status !== undefined &&
      !isValidProfileStatus(value.custom_status)) ||
    (value.activity_preference !== undefined &&
      !isActivityPreference(value.activity_preference)) ||
    (value.avatar !== null && typeof value.avatar !== 'string') ||
    typeof value.description !== 'string' ||
    typeof value.registered_at !== 'string'
  ) {
    throw unexpectedResponse();
  }

  return {
    displayName: value.name,
    ...(isActivityPreference(value.activity_preference)
      ? { activityPreference: value.activity_preference }
      : {}),
    ...(typeof value.custom_status === 'string'
      ? { customStatus: value.custom_status }
      : {}),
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

    return requestProfile(fetchImplementation, profileUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
    });
  };
}

/** Persist supplied profile fields through the authenticated Gateway route. */
export function createGatewayProfileUpdater(
  apiBaseUrl: string,
  {
    fetch: fetchImplementation = globalThis.fetch,
    appendAvatar = appendBrowserAvatar,
  }: GatewayProfileOptions = {},
): ProfileUpdater {
  const profileUrl = `${apiBaseUrl.replace(/\/$/, '')}${OWN_PROFILE_PATH}`;

  return async (input) => {
    const accessToken = getActiveSession()?.accessToken;
    if (!accessToken) {
      throw new GatewayProfileError(
        'missing_session',
        'No hay una sesión activa para actualizar el perfil.',
      );
    }

    const form = profileForm(input, appendAvatar);

    return requestProfile(fetchImplementation, profileUrl, {
      method: 'PATCH',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: form,
    });
  };
}

/** Bound fetch and body parsing on Web and Android. React Native's installed
 * AbortSignal lacks the static timeout API. The explicit race also releases a
 * preference editor when a fetch implementation ignores cancellation; a timed-out
 * PATCH is uncertain and must be reconciled by reading, never blindly replayed.
 */
async function requestProfile(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<OwnProfile> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(profileNetworkError());
    }, 10_000);
  });
  try {
    return await Promise.race([
      readProfileRequest(fetcher, url, { ...init, signal: controller.signal }),
      expired,
    ]);
  } finally {
    clearTimeout(timer);
  }
}
function profileNetworkError() {
  return new GatewayProfileError(
    'network_error',
    'No pudimos comunicarnos con el servidor.',
  );
}
async function readProfileRequest(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<OwnProfile> {
  let response: Response;
  try {
    response = await fetcher(url, init);
  } catch {
    throw profileNetworkError();
  }
  if (init.method === 'PATCH') checkUpdateResponse(response);
  else {
    if (response.status === 401)
      throw new GatewayProfileError(
        'unauthorized',
        'La sesión no permite consultar el perfil.',
      );
    if (response.status !== 200) throw unexpectedResponse();
  }
  try {
    return parseProfile(await response.json());
  } catch (error) {
    if (error instanceof GatewayProfileError) throw error;
    throw unexpectedResponse();
  }
}

function checkUpdateResponse(response: Response): void {
  if (response.status === 401) {
    throw new GatewayProfileError(
      'unauthorized',
      'La sesión no permite actualizar el perfil.',
    );
  }
  if (response.status === 422) {
    throw new GatewayProfileError(
      'invalid_profile',
      'El servidor rechazó los datos del perfil.',
    );
  }
  if (response.status === 502) {
    throw new GatewayProfileError(
      'avatar_unavailable',
      'No pudimos subir la imagen en este momento.',
    );
  }
  if (response.status !== 200) throw unexpectedResponse();
}

/** Preserve explicit empty strings while omitting unchanged fields. */
function profileForm(
  input: ProfileUpdateInput,
  appendAvatar: (form: FormData, avatar: ProfileAvatarUpload) => void,
): FormData {
  const form = new FormData();
  if (input.activityPreference !== undefined) {
    if (!isActivityPreference(input.activityPreference)) {
      throw new GatewayProfileError(
        'invalid_profile',
        'Elegí un estado de actividad válido.',
      );
    }
    form.append('activity_preference', input.activityPreference);
  }
  if (input.displayName !== undefined) form.append('name', input.displayName);
  if (input.description !== undefined) {
    form.append('description', input.description);
  }
  if (input.customStatus !== undefined)
    form.append('custom_status', input.customStatus);
  if (input.avatar) {
    appendAvatar(form, input.avatar);
  }

  return form;
}
