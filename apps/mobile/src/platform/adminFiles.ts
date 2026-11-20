import type { BannerCrop, ServerIconUpload, ServerMetricsCsv } from '@discordia/shared';
import { File, Paths } from 'expo-file-system';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import * as Sharing from 'expo-sharing';

/** A picked image with the pixel size the banner cropper needs. */
export type PickedImage = Readonly<{
  upload: Extract<ServerIconUpload, { kind: 'native' }>;
  width: number;
  height: number;
}>;

/** Let the user pick one image from the gallery; `undefined` when cancelled. */
export async function pickImage(fallbackName: string): Promise<PickedImage | undefined> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    quality: 1,
  });
  const asset = result.canceled ? undefined : result.assets[0];
  if (!asset) return undefined;
  return {
    width: asset.width,
    height: asset.height,
    upload: {
      kind: 'native',
      uri: asset.uri,
      fileName: asset.fileName ?? fallbackName,
      mimeType: asset.mimeType ?? 'image/jpeg',
      size: asset.fileSize ?? 0,
    },
  };
}

/**
 * Cut the chosen rectangle out of a picked image and return it as a new JPEG
 * upload. The crop happens on the device so the server receives exactly the
 * banner the user framed; the size is read back from the written file because
 * the upload validation needs the real byte count.
 */
export async function cropBanner(
  image: PickedImage,
  crop: BannerCrop,
): Promise<ServerIconUpload> {
  const result = await manipulateAsync(image.upload.uri, [{ crop }], {
    compress: 0.9,
    format: SaveFormat.JPEG,
  });
  return {
    kind: 'native',
    uri: result.uri,
    fileName: 'banner.jpg',
    mimeType: 'image/jpeg',
    size: new File(result.uri).size ?? 0,
  };
}

/**
 * Write a metrics export to the app cache and hand it to the system share
 * sheet, which is how a file leaves the app on Android.
 */
export async function shareCsv(csv: ServerMetricsCsv): Promise<void> {
  const file = new File(Paths.cache, csv.filename);
  file.create({ overwrite: true });
  file.write(csv.contents);
  await Sharing.shareAsync(file.uri, {
    mimeType: 'text/csv',
    dialogTitle: csv.filename,
  });
}
