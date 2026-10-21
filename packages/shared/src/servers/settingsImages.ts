import { validateServerBannerDimensions } from './settings';

export type ServerImageInfo = Readonly<{
  width: number;
  height: number;
  mimeType: string;
}>;
export type BannerCrop = Readonly<{
  originX: number;
  originY: number;
  width: number;
  height: number;
}>;
const invalidImage = () =>
  new Error(
    'Elegí una imagen JPEG, PNG o WebP válida, de hasta 5 MiB y 16 millones de píxeles.',
  );
const text = (bytes: Uint8Array, start: number, length: number) =>
  String.fromCharCode(...bytes.subarray(start, start + length));

/** Inspect bounded original bytes before a platform decoder or cropper sees them.
 * Container dimensions bound decoder work; they do not prove decodability. Each
 * platform must also fully decode and check the resulting dimensions. Servers
 * independently validates the final upload, including container integrity.
 */
export function inspectServerImage(
  bytes: Uint8Array,
  mimeType: string,
): ServerImageInfo {
  if (!bytes.length || bytes.length > 5_242_880) throw invalidImage();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let dimensions: readonly [number, number] | undefined;
  if (
    mimeType === 'image/png' &&
    bytes.length >= 33 &&
    text(bytes, 0, 8) === '\x89PNG\r\n\x1a\n' &&
    text(bytes, 12, 4) === 'IHDR'
  )
    dimensions = [view.getUint32(16), view.getUint32(20)];
  if (mimeType === 'image/jpeg' && bytes[0] === 255 && bytes[1] === 216)
    dimensions = jpegDimensions(bytes, view);
  if (
    mimeType === 'image/webp' &&
    bytes.length >= 30 &&
    text(bytes, 0, 4) === 'RIFF' &&
    text(bytes, 8, 4) === 'WEBP'
  )
    dimensions = webpDimensions(bytes, view);
  if (!dimensions) throw invalidImage();
  validateServerImageDimensions(...dimensions);
  return { width: dimensions[0], height: dimensions[1], mimeType };
}

/** Check decoder results as well as headers; picker metadata is not authority. */
export function validateServerImageDimensions(width: number, height: number) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width * height > 16_000_000
  )
    throw invalidImage();
}

function jpegDimensions(
  bytes: Uint8Array,
  view: DataView,
): readonly [number, number] | undefined {
  let offset = 2;
  while (offset + 4 < bytes.length) {
    if (bytes[offset++] !== 255) return;
    while (bytes[offset] === 255) offset++;
    const marker = bytes[offset++];
    if (marker === 217 || marker === 218) return;
    if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
    if (offset + 2 > bytes.length) return;
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > bytes.length) return;
    if (
      [
        192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207,
      ].includes(marker)
    ) {
      if (length < 8) return;
      return [view.getUint16(offset + 5), view.getUint16(offset + 3)];
    }
    offset += length;
  }
}

function webpDimensions(
  bytes: Uint8Array,
  view: DataView,
): readonly [number, number] | undefined {
  const kind = text(bytes, 12, 4);
  if (view.getUint32(4, true) + 8 !== bytes.length) return;
  if (kind === 'VP8X') return [1 + uint24(bytes, 24), 1 + uint24(bytes, 27)];
  if (
    kind === 'VP8 ' &&
    bytes[23] === 157 &&
    bytes[24] === 1 &&
    bytes[25] === 42
  )
    return [view.getUint16(26, true) & 16383, view.getUint16(28, true) & 16383];
  if (kind === 'VP8L' && bytes[20] === 47) {
    const packed = view.getUint32(21, true);
    return [(packed & 16383) + 1, ((packed >>> 14) & 16383) + 1];
  }
}
function uint24(bytes: Uint8Array, offset: number) {
  return bytes[offset] + bytes[offset + 1] * 256 + bytes[offset + 2] * 65536;
}

/** Feasible ratios respect both output minima; a 4:1 banner needs 1280×320.
 * Source orientation must already match the displayed decoded image. Controls
 * use these bounds rather than silently enlarging a crop that is too small.
 */
export function bannerRatioBounds(width: number, height: number) {
  validateServerImageDimensions(width, height);
  const min = Math.max(2, 960 / height);
  const max = Math.min(4, width / 320);
  if (width < 960 || height < 320 || min > max)
    throw new Error(
      'La imagen no permite un banner de al menos 960 × 320 sin ampliarla.',
    );
  return { min, max, initial: Math.max(min, Math.min(3, max)) };
}

/** Return integer source pixels, never a resize or a provider command.
 * Zoom is bounded by the minimum output, and positions are normalized so Web
 * pointer/keyboard and native touch/accessibility controls share geometry.
 */
export function serverBannerCrop(
  width: number,
  height: number,
  ratio: number,
  zoom = 1,
  x = 0.5,
  y = 0.5,
): BannerCrop {
  if (![ratio, zoom, x, y].every(Number.isFinite))
    throw new Error('El recorte no es válido.');
  const bounds = bannerRatioBounds(width, height);
  const selected = Math.max(bounds.min, Math.min(ratio, bounds.max));
  const baseHeight = Math.min(height, Math.floor(width / selected));
  const minimumHeight = Math.max(320, Math.ceil(960 / selected));
  const cropHeight = Math.max(
    minimumHeight,
    Math.floor(baseHeight / Math.max(1, zoom)),
  );
  const cropWidth = Math.floor(cropHeight * selected);
  const error = validateServerBannerDimensions(cropWidth, cropHeight);
  if (error || cropWidth > width || cropHeight > height)
    throw new Error(error || 'El recorte no entra en la imagen.');
  return {
    originX: Math.round((width - cropWidth) * Math.max(0, Math.min(x, 1))),
    originY: Math.round((height - cropHeight) * Math.max(0, Math.min(y, 1))),
    width: cropWidth,
    height: cropHeight,
  };
}

/** UI zoom stops at the last crop that can meet both pixel minima. */
export function bannerCropZoomLimit(
  width: number,
  height: number,
  ratio: number,
) {
  const bounds = bannerRatioBounds(width, height);
  const selected = Math.max(bounds.min, Math.min(ratio, bounds.max));
  return Math.min(
    4,
    Math.min(height, Math.floor(width / selected)) /
      Math.max(320, Math.ceil(960 / selected)),
  );
}
