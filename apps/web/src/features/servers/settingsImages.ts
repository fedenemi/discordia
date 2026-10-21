import {
  inspectServerImage,
  validateServerImageDimensions,
  validateServerBannerDimensions,
  type BannerCrop,
  type ServerIconUpload,
} from '@discordia/shared';

export type PreparedImage = {
  upload: ServerIconUpload;
  bitmap: ImageBitmap;
  dispose: () => void;
};
/** Decode only bounded supported original files. Bitmap orientation is also the
 * canvas coordinate system, so the exported crop never relies on EXIF hints. */
export async function prepareSettingsImage(
  file: Blob,
  fileName: string,
): Promise<PreparedImage> {
  if (file.size > 5_242_880)
    throw new Error('La imagen supera el límite de 5 MiB.');
  inspectServerImage(new Uint8Array(await file.arrayBuffer()), file.type);
  const bitmap = await createImageBitmap(file, {
    imageOrientation: 'from-image',
  });
  try {
    validateServerImageDimensions(bitmap.width, bitmap.height);
  } catch (error) {
    bitmap.close();
    throw error;
  }
  return {
    upload: {
      kind: 'web',
      data: file,
      fileName,
      mimeType: file.type,
      size: file.size,
    },
    bitmap,
    dispose: () => bitmap.close(),
  };
}

/** Export the displayed rectangle at source resolution; no resize/upscale and no
 * upload occur here. Revalidate the actual encoded result before changing draft. */
export async function exportSettingsBanner(
  source: PreparedImage,
  crop: BannerCrop,
): Promise<ServerIconUpload> {
  const canvas = document.createElement('canvas');
  canvas.width = crop.width;
  canvas.height = crop.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No pudimos preparar el recorte.');
  context.drawImage(
    source.bitmap,
    crop.originX,
    crop.originY,
    crop.width,
    crop.height,
    0,
    0,
    crop.width,
    crop.height,
  );
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (value) =>
        value
          ? resolve(value)
          : reject(new Error('No pudimos exportar el recorte.')),
      source.upload.mimeType,
      0.9,
    ),
  );
  const prepared = await prepareSettingsImage(
    blob,
    `server-banner.${blob.type === 'image/jpeg' ? 'jpg' : blob.type === 'image/webp' ? 'webp' : 'png'}`,
  );
  try {
    const error = validateServerBannerDimensions(
      prepared.bitmap.width,
      prepared.bitmap.height,
    );
    if (error) throw new Error(error);
    return prepared.upload;
  } finally {
    prepared.dispose();
    canvas.width = 0;
    canvas.height = 0;
  }
}
