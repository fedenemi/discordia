import type { File as NativeFile } from 'expo-file-system';
import {
  inspectServerImage,
  validateServerImageDimensions,
  validateServerBannerDimensions,
  type ServerIconUpload,
  type BannerCrop,
} from '@discordia/shared';
import { pickMobileServerIcon } from './mobileServerIconPicker';

export type NativePreparedImage = {
  upload: ServerIconUpload;
  width: number;
  height: number;
};
/** Reuse the patched original-asset chooser. Header checks run before native
 * decoding, and renderAsync verifies the orientation-aware pixel coordinate
 * system used by the crop UI. No native picker editing is enabled.
 */
export async function chooseSettingsImage(): Promise<NativePreparedImage | undefined> {
  const upload = await pickMobileServerIcon();
  if (!upload || upload.kind !== 'native') return;
  await inspectNativeImage(upload.uri, upload.mimeType);
  const dimensions = await decodeNativeImage(upload.uri);
  return { upload, ...dimensions };
}

/** Decoder dimensions share the displayed orientation, including EXIF rotation. */
async function decodeNativeImage(uri: string) {
  const { ImageManipulator } = await import('expo-image-manipulator');
  const context = ImageManipulator.manipulate(uri);
  try {
    const image = await context.renderAsync();
    try {
      validateServerImageDimensions(image.width, image.height);
      return { width: image.width, height: image.height };
    } finally {
      image.release();
    }
  } finally {
    context.release();
  }
}

async function inspectNativeImage(uri: string, mimeType: string) {
  const { File } = await import('expo-file-system');
  const file = new File(uri);
  if (!file.exists || file.size > 5_242_880)
    throw new Error('Elegí una imagen de hasta 5 MiB.');
  return inspectServerImage(await file.bytes(), mimeType);
}

/** Only files created by this exporter are owned by the editor. Original picker
 * assets are borrowed and must never be deleted. A late export is deleted by its
 * retired selection owner even when native work could not be cancelled.
 */
export async function cropSettingsBanner(
  source: NativePreparedImage,
  crop: BannerCrop,
): Promise<ServerIconUpload> {
  if (source.upload.kind !== 'native') throw new Error('La imagen no está disponible.');
  const { ImageManipulator, SaveFormat } = await import('expo-image-manipulator');
  const { File } = await import('expo-file-system');
  const context = ImageManipulator.manipulate(source.upload.uri);
  let owned: NativeFile | undefined;
  try {
    context.crop(crop);
    const image = await context.renderAsync();
    try {
      const format =
        source.upload.mimeType === 'image/jpeg'
          ? SaveFormat.JPEG
          : source.upload.mimeType === 'image/webp'
            ? SaveFormat.WEBP
            : SaveFormat.PNG;
      const result = await image.saveAsync({ format, compress: 0.9 });
      owned = new File(result.uri);
      const mimeType = `image/${format}`;
      const dimensions = await inspectNativeImage(result.uri, mimeType);
      const error = validateServerBannerDimensions(dimensions.width, dimensions.height);
      if (error) throw new Error(error);
      const decoded = await decodeNativeImage(result.uri);
      const decodedError = validateServerBannerDimensions(decoded.width, decoded.height);
      if (decodedError) throw new Error(decodedError);
      return {
        kind: 'native',
        uri: result.uri,
        fileName: `server-banner.${format}`,
        mimeType,
        size: owned.size,
      };
    } finally {
      image.release();
    }
  } catch (error) {
    if (owned?.exists) owned.delete();
    throw error;
  } finally {
    context.release();
  }
}

export async function releaseSettingsCrop(upload: ServerIconUpload) {
  if (upload.kind !== 'native') return;
  const { File } = await import('expo-file-system');
  const file = new File(upload.uri);
  if (file.exists) file.delete();
}
