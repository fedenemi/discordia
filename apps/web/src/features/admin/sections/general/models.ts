import {
  bannerCropZoomLimit,
  bannerRatioBounds,
  serverBannerCrop,
  type BannerCrop,
  type MetricDay,
  type ServerDeletionRecoveryStore,
  type ServerIconUpload,
} from '@discordia/shared';

/** Decoded size of the image being cropped. */
export type ImageSize = Readonly<{ width: number; height: number }>;

/** Crop choice in the shared helper's normalised terms. */
export type CropState = Readonly<{
  ratio: number;
  zoom: number;
  /** 0–1 position of the crop inside the free horizontal/vertical space. */
  x: number;
  y: number;
}>;

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(value, max));

/** Starting crop: the shared initial ratio, no zoom, centred. */
export function initialCrop(size: ImageSize): CropState {
  const bounds = bannerRatioBounds(size.width, size.height);
  return { ratio: bounds.initial, zoom: 1, x: 0.5, y: 0.5 };
}

/**
 * Keep a crop inside what the shared rules allow for this image: the ratio
 * within the feasible 2:1–4:1 range and the zoom below the point where the
 * output would drop under the minimum banner size.
 */
export function constrainCrop(size: ImageSize, crop: CropState): CropState {
  const bounds = bannerRatioBounds(size.width, size.height);
  const ratio = clamp(crop.ratio, bounds.min, bounds.max);
  const limit = bannerCropZoomLimit(size.width, size.height, ratio);
  return {
    ratio,
    zoom: clamp(crop.zoom, 1, Math.max(1, limit)),
    x: clamp(crop.x, 0, 1),
    y: clamp(crop.y, 0, 1),
  };
}

/** Source-pixel rectangle for a crop choice, from the shared geometry. */
export function cropPixels(size: ImageSize, crop: CropState): BannerCrop {
  const safe = constrainCrop(size, crop);
  return serverBannerCrop(
    size.width,
    size.height,
    safe.ratio,
    safe.zoom,
    safe.x,
    safe.y,
  );
}

/** The crop rectangle as percentages of the preview, for CSS positioning. */
export function cropRectangle(size: ImageSize, crop: CropState) {
  const pixels = cropPixels(size, crop);
  return {
    left: (pixels.originX / size.width) * 100,
    top: (pixels.originY / size.height) * 100,
    width: (pixels.width / size.width) * 100,
    height: (pixels.height / size.height) * 100,
  };
}

/**
 * Move the crop by a fraction of the whole image (a pointer drag or an arrow
 * key). The shared helper positions the crop within the *free* space, so the
 * fraction is rescaled; with no free space on an axis the crop cannot move.
 */
export function moveCrop(
  size: ImageSize,
  crop: CropState,
  dx: number,
  dy: number,
): CropState {
  const pixels = cropPixels(size, crop);
  const freeX = size.width - pixels.width;
  const freeY = size.height - pixels.height;
  return constrainCrop(size, {
    ...crop,
    x: freeX > 0 ? crop.x + (dx * size.width) / freeX : crop.x,
    y: freeY > 0 ? crop.y + (dy * size.height) / freeY : crop.y,
  });
}

/** A browser file in the shape the shared upload contracts expect. */
export function toUpload(file: Blob, fileName: string): ServerIconUpload {
  return {
    kind: 'web',
    data: file,
    fileName,
    mimeType: file.type,
    size: file.size,
  };
}

export type ChartPoint = Readonly<{
  date: string;
  /** `null` when the day has no data; it leaves a gap in the line. */
  count: number | null;
  x: number;
  y: number;
}>;

export type ChartModel = Readonly<{
  points: readonly ChartPoint[];
  /** SVG path over the days that have data, broken at gaps. */
  path: string;
  max: number;
}>;

/**
 * Scale a metric's daily values into a `width` × `height` drawing area. The
 * vertical scale always starts at zero so a small change is not exaggerated,
 * and a day without data breaks the line instead of being drawn as zero.
 */
export function chartModel(
  daily: readonly MetricDay[],
  width: number,
  height: number,
): ChartModel {
  const max = Math.max(1, ...daily.map((day) => day.count ?? 0));
  const step = daily.length > 1 ? width / (daily.length - 1) : 0;
  const points = daily.map((day, index) => ({
    date: day.date,
    count: day.count,
    x: daily.length > 1 ? index * step : width / 2,
    y: height - ((day.count ?? 0) / max) * height,
  }));
  let path = '';
  let drawing = false;
  for (const point of points) {
    if (point.count === null) {
      drawing = false;
      continue;
    }
    path += `${drawing ? 'L' : 'M'}${point.x.toFixed(1)} ${point.y.toFixed(1)} `;
    drawing = true;
  }
  return { points, path: path.trim(), max };
}

const RECOVERY_KEY = 'discordia.serverDeletions';

function readAll(storage: Storage): Record<string, string[]> {
  try {
    const value: unknown = JSON.parse(storage.getItem(RECOVERY_KEY) ?? '{}');
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, string[]>)
      : {};
  } catch {
    return {};
  }
}

/**
 * Remember, per user, the servers whose deletion was requested. The shared
 * deletion flow writes the reference *before* sending the command, so that an
 * interrupted request can still be checked later; only ids are stored, never
 * the confirmation text or a credential.
 */
export function createDeletionRecoveryStore(
  storage: Storage = localStorage,
): ServerDeletionRecoveryStore {
  const write = (userId: string, ids: string[]) => {
    const all = readAll(storage);
    if (ids.length) all[userId] = ids;
    else delete all[userId];
    storage.setItem(RECOVERY_KEY, JSON.stringify(all));
  };
  return {
    read: async (userId) => readAll(storage)[userId] ?? [],
    remember: async (userId, serverId) => {
      const ids = readAll(storage)[userId] ?? [];
      write(userId, [...new Set([...ids, serverId])]);
    },
    forget: async (userId, serverId) => {
      const ids = readAll(storage)[userId] ?? [];
      write(
        userId,
        ids.filter((id) => id !== serverId),
      );
    },
  };
}
