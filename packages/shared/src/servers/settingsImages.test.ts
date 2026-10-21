import { expect, it } from 'vitest';
import {
  bannerRatioBounds,
  inspectServerImage,
  serverBannerCrop,
} from './settingsImages';
function png(width = 1200, height = 1200) {
  const bytes = new Uint8Array(33);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  bytes.set([73, 72, 68, 82], 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}
it('inspects supported original dimensions before decode and rejects MIME/container mismatches', () => {
  expect(inspectServerImage(png(), 'image/png')).toEqual({
    width: 1200,
    height: 1200,
    mimeType: 'image/png',
  });
  for (const mime of ['image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml'])
    expect(() => inspectServerImage(png(), mime)).toThrow();
  expect(() => inspectServerImage(new Uint8Array(), 'image/png')).toThrow();
  expect(() =>
    inspectServerImage(new Uint8Array(5_242_881), 'image/png'),
  ).toThrow();
  expect(() => inspectServerImage(png(4001, 4000), 'image/png')).toThrow();
  expect(() => inspectServerImage(png(0, 100), 'image/png')).toThrow();
});
it('reads JPEG SOF and rejects truncated or invalid segments', () => {
  const bytes = new Uint8Array([
    255, 216, 255, 192, 0, 8, 8, 1, 144, 4, 176, 3, 255, 217,
  ]);
  expect(inspectServerImage(bytes, 'image/jpeg')).toMatchObject({
    width: 1200,
    height: 400,
  });
  expect(() =>
    inspectServerImage(bytes.subarray(0, 9), 'image/jpeg'),
  ).toThrow();
});
it('reads WebP extended/lossless/lossy dimensions without trusting picker values', () => {
  const bytes = new Uint8Array(30);
  const view = new DataView(bytes.buffer);
  bytes.set([...'RIFF'].map((c) => c.charCodeAt(0)));
  view.setUint32(4, 22, true);
  bytes.set(
    [...'WEBPVP8X'].map((c) => c.charCodeAt(0)),
    8,
  );
  bytes[24] = 175;
  bytes[25] = 4;
  bytes[27] = 143;
  bytes[28] = 1;
  expect(inspectServerImage(bytes, 'image/webp')).toMatchObject({
    width: 1200,
    height: 400,
  });
  bytes.set(
    [...'VP8 '].map((c) => c.charCodeAt(0)),
    12,
  );
  bytes.set([157, 1, 42], 23);
  view.setUint16(26, 1200, true);
  view.setUint16(28, 400, true);
  expect(inspectServerImage(bytes, 'image/webp')).toMatchObject({
    width: 1200,
    height: 400,
  });
  bytes.set(
    [...'VP8L'].map((c) => c.charCodeAt(0)),
    12,
  );
  bytes[20] = 47;
  view.setUint32(21, 1199 + (399 << 14), true);
  expect(inspectServerImage(bytes, 'image/webp')).toMatchObject({
    width: 1200,
    height: 400,
  });
});
it('crops a square at native pixels, bounds zoom and rejects impossible output', () => {
  expect(serverBannerCrop(1200, 1200, 3)).toEqual({
    originX: 0,
    originY: 400,
    width: 1200,
    height: 400,
  });
  expect(serverBannerCrop(1200, 1200, 3, 100, 1, 1)).toEqual({
    originX: 240,
    originY: 880,
    width: 960,
    height: 320,
  });
  expect(() => bannerRatioBounds(600, 600)).toThrow();
  expect(bannerRatioBounds(1200, 1200).max).toBe(3.75);
  expect(serverBannerCrop(1280, 320, 4)).toEqual({
    originX: 0,
    originY: 0,
    width: 1280,
    height: 320,
  });
  expect(bannerRatioBounds(960, 320)).toEqual({ min: 3, max: 3, initial: 3 });
});
it('keeps integer crop rectangles inside portrait/landscape sources at all feasible ratios', () => {
  for (const [width, height] of [
    [1200, 1200],
    [4032, 3024],
    [960, 320],
    [1000, 400],
    [4000, 1000],
  ]) {
    const bounds = bannerRatioBounds(width, height);
    for (let ratio = bounds.min; ratio <= bounds.max; ratio += 0.1) {
      const crop = serverBannerCrop(width, height, ratio, 2, 1, 1);
      expect(crop.width).toBeGreaterThanOrEqual(960);
      expect(crop.height).toBeGreaterThanOrEqual(320);
      expect(crop.width).toBeGreaterThanOrEqual(2 * crop.height);
      expect(crop.width).toBeLessThanOrEqual(4 * crop.height);
      expect(crop.originX + crop.width).toBeLessThanOrEqual(width);
      expect(crop.originY + crop.height).toBeLessThanOrEqual(height);
    }
  }
});
