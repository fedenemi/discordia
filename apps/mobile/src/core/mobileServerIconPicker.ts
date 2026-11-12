import * as ImagePicker from 'expo-image-picker';
import { useEffect, useRef, useState } from 'react';
import { validateServerIcon, type ServerIconUpload } from '@discordia/shared';

export class ServerIconPickerError extends Error {
  constructor(
    public readonly code: 'permission_denied' | 'unavailable' | 'invalid_image',
    message?: string,
  ) {
    super(
      message ??
        (code === 'permission_denied'
          ? 'Necesitamos permiso para elegir una imagen.'
          : 'No pudimos preparar la imagen seleccionada.'),
    );
    this.name = 'ServerIconPickerError';
  }
}

type Picker = Pick<
  typeof ImagePicker,
  'requestMediaLibraryPermissionsAsync' | 'launchImageLibraryAsync'
>;

type Options = Readonly<{
  picker?: Picker;
  fetch?: typeof fetch;
  /** Feature rules for the original file; server icons are the default. */
  validate?: (image: ServerIconUpload) => string | undefined;
}>;

type PickerAsset = Readonly<{
  uri: string;
  mimeType?: string | null;
  fileSize?: number | null;
  fileName?: string | null;
}>;

type ImageMetadata = Readonly<{ mimeType: string; size: number }>;

function defaultFileName(mimeType: string): string {
  if (mimeType === 'image/jpeg') return 'server-icon.jpg';
  if (mimeType === 'image/webp') return 'server-icon.webp';
  if (mimeType === 'image/gif') return 'image.gif';
  return 'server-icon.png';
}

async function readAssetMetadata(
  asset: PickerAsset,
  fetchImplementation: typeof fetch,
): Promise<ImageMetadata> {
  let mimeType = asset.mimeType || undefined;
  let size = asset.fileSize ?? undefined;
  if (!mimeType || size === undefined) {
    try {
      const response = await fetchImplementation(asset.uri);
      if (!response.ok) throw new Error('File metadata is unavailable');
      const file = await response.blob();
      mimeType ||= file.type || undefined;
      size ??= file.size;
    } catch {
      throw new ServerIconPickerError('unavailable');
    }
  }
  if (!mimeType || size === undefined) {
    throw new ServerIconPickerError('invalid_image');
  }
  return { mimeType, size };
}

function createMobileIcon(
  asset: PickerAsset,
  metadata: ImageMetadata,
  validate: NonNullable<Options['validate']>,
): ServerIconUpload {
  const icon: ServerIconUpload = {
    kind: 'native',
    uri: asset.uri,
    fileName: asset.fileName || defaultFileName(metadata.mimeType),
    mimeType: metadata.mimeType,
    size: metadata.size,
  };
  const validationError = validate(icon);
  if (validationError) {
    throw new ServerIconPickerError('invalid_image', validationError);
  }
  return icon;
}

export async function pickMobileServerIcon({
  picker = ImagePicker,
  fetch: fetchImplementation = globalThis.fetch,
  validate = validateServerIcon,
}: Options = {}): Promise<ServerIconUpload | undefined> {
  let permission: Awaited<ReturnType<Picker['requestMediaLibraryPermissionsAsync']>>;
  try {
    permission = await picker.requestMediaLibraryPermissionsAsync();
  } catch {
    throw new ServerIconPickerError('unavailable');
  }
  if (!permission.granted) {
    throw new ServerIconPickerError('permission_denied');
  }

  let result: Awaited<ReturnType<Picker['launchImageLibraryAsync']>>;
  try {
    result = await picker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      // Validate the original asset before any native crop/format conversion.
      // Expo's Android cropper can crash when an unsupported image cannot decode.
      allowsEditing: false,
      quality: 1,
    });
  } catch {
    throw new ServerIconPickerError('unavailable');
  }
  if (result.canceled) return undefined;

  const asset = result.assets[0];
  if (!asset?.uri) throw new ServerIconPickerError('unavailable');
  const metadata = await readAssetMetadata(asset, fetchImplementation);
  return createMobileIcon(asset, metadata, validate);
}

/**
 * Own native selection for one mounted creation form. Activity replacement or
 * navigation retires the old callback; a late result must not select an image or
 * report an error in another form. The immediate ref also blocks same-tick
 * presses before React renders the pending state. Backgrounding for the chooser
 * keeps this owner alive, and Shared still owns validation and creation rules.
 */
export function useMobileServerIconPicker(selection: {
  setIcon: (icon: ServerIconUpload) => void;
  rejectIconSelection: (message: string) => void;
}) {
  const pending = useRef<{ retired: boolean } | undefined>(undefined);
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState('');
  useEffect(
    () => () => {
      if (pending.current) pending.current.retired = true;
      pending.current = undefined;
    },
    [],
  );

  async function choose() {
    if (pending.current) return;
    const attempt = { retired: false };
    pending.current = attempt;
    setChoosing(true);
    setError('');
    try {
      const selected = await pickMobileServerIcon();
      if (!attempt.retired && selected) selection.setIcon(selected);
    } catch (failure) {
      if (attempt.retired) return;
      if (failure instanceof ServerIconPickerError && failure.code === 'invalid_image') {
        selection.rejectIconSelection(failure.message);
      } else {
        setError(
          failure instanceof ServerIconPickerError
            ? failure.message
            : 'No pudimos preparar la imagen seleccionada.',
        );
      }
    } finally {
      if (pending.current === attempt) pending.current = undefined;
      if (!attempt.retired) setChoosing(false);
    }
  }
  return { choose, choosing, error, clearError: () => setError('') };
}
