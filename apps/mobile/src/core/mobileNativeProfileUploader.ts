import {
  createGatewayProfileReader,
  GatewayProfileError,
  getActiveSession,
  getSessionState,
  isActivityPreference,
  type OwnProfile,
  type ProfileAvatarUpload,
  type ProfileUpdater,
} from '@discordia/shared';
import {
  File,
  UploadType,
  type UploadOptions,
  type UploadResult,
} from 'expo-file-system';

const OWN_PROFILE_PATH = '/api/v1/users/me/profile';

type NativeAvatar = Exclude<
  ProfileAvatarUpload,
  Readonly<{ data: Blob; fileName: string }>
>;

type NativeFileUpload = (
  uri: string,
  url: string,
  options: UploadOptions,
) => Promise<UploadResult>;

type Options = Readonly<{
  reader?: () => Promise<OwnProfile>;
  upload?: NativeFileUpload;
}>;

function createDefaultReader(apiBaseUrl: string): () => Promise<OwnProfile> {
  const readProfile = createGatewayProfileReader(apiBaseUrl);
  return () => {
    const user = getSessionState().user;
    if (!user) {
      return Promise.reject(
        new GatewayProfileError(
          'missing_session',
          'No hay una sesión activa para consultar el perfil.',
        ),
      );
    }
    return readProfile(user);
  };
}

function uploadFile(
  uri: string,
  url: string,
  options: UploadOptions,
): Promise<UploadResult> {
  return new File(uri).upload(url, options);
}

function errorForStatus(status: number): GatewayProfileError | undefined {
  if (status === 401) {
    return new GatewayProfileError(
      'unauthorized',
      'La sesión no permite actualizar el perfil.',
    );
  }
  if (status === 422) {
    return new GatewayProfileError(
      'invalid_profile',
      'El servidor rechazó los datos del perfil.',
    );
  }
  if (status === 502) {
    return new GatewayProfileError(
      'avatar_unavailable',
      'No pudimos subir la imagen en este momento.',
    );
  }
  if (status !== 200) {
    return new GatewayProfileError(
      'unexpected_response',
      'El servidor devolvió una respuesta inesperada.',
    );
  }
  return undefined;
}

function isNativeAvatar(avatar: ProfileAvatarUpload): avatar is NativeAvatar {
  return !('data' in avatar);
}

/**
 * Upload Android photo-library files through Expo's native file transport.
 * React Native's fetch/FormData bridge can fail before it opens the HTTP
 * connection for an image-picker URI, even though text-only profile edits work.
 */
export function createMobileNativeProfileUploader(
  apiBaseUrl: string,
  { reader = createDefaultReader(apiBaseUrl), upload = uploadFile }: Options = {},
): ProfileUpdater {
  const profileUrl = `${apiBaseUrl.replace(/\/$/, '')}${OWN_PROFILE_PATH}`;

  return async input => {
    if (
      input.activityPreference !== undefined &&
      !isActivityPreference(input.activityPreference)
    ) {
      throw new GatewayProfileError(
        'invalid_profile',
        'Elegí un estado de actividad válido.',
      );
    }
    if (!input.avatar || !isNativeAvatar(input.avatar)) {
      throw new GatewayProfileError(
        'invalid_profile',
        'No pudimos preparar la imagen seleccionada.',
      );
    }

    const accessToken = getActiveSession()?.accessToken;
    if (!accessToken) {
      throw new GatewayProfileError(
        'missing_session',
        'No hay una sesión activa para actualizar el perfil.',
      );
    }

    let response: UploadResult;
    try {
      response = await upload(input.avatar.uri, profileUrl, {
        httpMethod: 'PATCH',
        uploadType: UploadType.MULTIPART,
        fieldName: 'avatar',
        mimeType: input.avatar.mimeType,
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        parameters: profileParameters(input),
      });
    } catch {
      throw new GatewayProfileError(
        'network_error',
        'No pudimos comunicarnos con el servidor.',
      );
    }

    const statusError = errorForStatus(response.status);
    if (statusError) throw statusError;

    return reader();
  };
}

function profileParameters(input: Parameters<ProfileUpdater>[0]) {
  return {
    ...(input.activityPreference !== undefined
      ? { activity_preference: input.activityPreference }
      : {}),
    ...(input.customStatus !== undefined ? { custom_status: input.customStatus } : {}),
    ...(input.displayName !== undefined ? { name: input.displayName } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
  };
}
