import { useRef, useState } from 'react';

import { isValidProfileStatus } from './profile';
import { GatewayProfileError } from './gatewayProfile';
import type {
  OwnProfile,
  ProfileAvatarUpload,
  ProfileUpdateInput,
  ProfileUpdater,
} from './profile';

export const PROFILE_NAME_MAX_LENGTH = 100;
export const PROFILE_DESCRIPTION_MAX_LENGTH = 500;
export const PROFILE_AVATAR_MAX_BYTES = 5 * 1024 * 1024;
export const PROFILE_AVATAR_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export type ProfileEditValues = Readonly<{
  displayName: string;
  customStatus?: string;
  description: string;
  avatar?: ProfileAvatarUpload;
}>;

export type ProfileEditErrors = Partial<
  Record<'displayName' | 'description' | 'avatar' | 'customStatus', string>
>;

export function validateProfileEdit(
  values: ProfileEditValues,
): ProfileEditErrors {
  const errors: ProfileEditErrors = {};
  const displayName = values.displayName.trim();
  if (!displayName) {
    errors.displayName = 'Ingresá un nombre.';
  } else if (displayName.includes('\0')) {
    errors.displayName = 'El nombre contiene un carácter no permitido.';
  } else if (displayName.length > PROFILE_NAME_MAX_LENGTH) {
    errors.displayName = `Usá hasta ${PROFILE_NAME_MAX_LENGTH} caracteres.`;
  }

  if (values.description.includes('\0')) {
    errors.description = 'La descripción contiene un carácter no permitido.';
  } else if (values.description.length > PROFILE_DESCRIPTION_MAX_LENGTH) {
    errors.description = `Usá hasta ${PROFILE_DESCRIPTION_MAX_LENGTH} caracteres.`;
  }

  const status = values.customStatus?.trim() ?? '';
  if (!isValidProfileStatus(status)) {
    errors.customStatus = 'Usá hasta 64 caracteres sin caracteres nulos.';
  }

  const avatarError = values.avatar && validateAvatar(values.avatar);
  if (avatarError) errors.avatar = avatarError;
  return errors;
}

/** Refuse a wrong type or an oversized image before uploading it. The browser
 * knows the size from the Blob and Android from the picker; when a picker
 * reports no size the image is sent and Users remains the limit's authority. */
function validateAvatar(avatar: ProfileAvatarUpload): string | undefined {
  const [mimeType, size] =
    'data' in avatar
      ? [avatar.data.type, avatar.data.size]
      : [avatar.mimeType, avatar.fileSize];
  if (
    !PROFILE_AVATAR_TYPES.includes(
      mimeType as (typeof PROFILE_AVATAR_TYPES)[number],
    )
  ) {
    return 'Elegí una imagen JPG, PNG o WebP.';
  }
  if (size !== undefined && size > PROFILE_AVATAR_MAX_BYTES) {
    return 'La imagen puede pesar hasta 5 MB.';
  }
  return undefined;
}

export function createProfileUpdate(
  profile: OwnProfile,
  values: ProfileEditValues,
): ProfileUpdateInput {
  const displayName = values.displayName.trim();
  const currentDescription = profile.description ?? '';
  return {
    ...(displayName !== profile.displayName ? { displayName } : {}),
    ...(values.description !== currentDescription
      ? { description: values.description }
      : {}),
    ...(values.customStatus !== undefined &&
    values.customStatus.trim() !== (profile.customStatus ?? '')
      ? { customStatus: values.customStatus.trim() }
      : {}),
    ...(values.avatar ? { avatar: values.avatar } : {}),
  };
}

function profileUpdateError(error: unknown): string {
  if (!(error instanceof GatewayProfileError)) {
    return 'No pudimos guardar el perfil. Intentá nuevamente.';
  }
  if (error.code === 'invalid_profile') {
    return 'El servidor rechazó los datos. Revisalos e intentá nuevamente.';
  }
  if (error.code === 'avatar_unavailable') return error.message;
  if (error.code === 'missing_session' || error.code === 'unauthorized') {
    return 'Tu sesión ya no permite guardar cambios. Volvé a iniciar sesión.';
  }
  return 'No pudimos guardar el perfil. Intentá nuevamente.';
}

export function useProfileEditor(
  profile: OwnProfile,
  updater: ProfileUpdater,
  onUpdated: (profile: OwnProfile) => void,
) {
  const [values, setValues] = useState<ProfileEditValues>({
    displayName: profile.displayName,
    description: profile.description ?? '',
    customStatus: profile.customStatus ?? '',
  });
  const [errors, setErrors] = useState<ProfileEditErrors>({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  function setField<K extends keyof ProfileEditValues>(
    field: K,
    value: ProfileEditValues[K],
  ) {
    setValues((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
    setFormError('');
  }

  async function submit(): Promise<void> {
    if (submitting.current) return;
    const nextErrors = validateProfileEdit(values);
    setErrors(nextErrors);
    setFormError('');
    if (Object.values(nextErrors).some(Boolean)) return;

    const update = createProfileUpdate(profile, values);
    if (Object.keys(update).length === 0) {
      onUpdated(profile);
      return;
    }

    submitting.current = true;
    setBusy(true);
    try {
      onUpdated(await updater(update));
    } catch (error) {
      setFormError(profileUpdateError(error));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return { values, setField, errors, formError, busy, submit };
}
