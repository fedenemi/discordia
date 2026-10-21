import { afterEach, expect, it, vi } from 'vitest';
import { prepareSettingsImage, exportSettingsBanner } from './settingsImages';
function file(width = 1200, height = 1200, mime = 'image/png') {
  const bytes = new Uint8Array(33);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  bytes.set([73, 72, 68, 82], 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  const blob = new Blob([bytes], { type: mime });
  Object.defineProperty(blob, 'arrayBuffer', {
    value: async () => bytes.buffer,
  });
  return blob;
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it('inspects originals before decoding and normalizes EXIF through the bitmap orientation option', async () => {
  const close = vi.fn();
  const decode = vi
    .fn()
    .mockResolvedValue({ width: 1200, height: 1200, close });
  vi.stubGlobal('createImageBitmap', decode);
  const source = await prepareSettingsImage(file(), 'original.png');
  expect(decode).toHaveBeenCalledWith(expect.any(Blob), {
    imageOrientation: 'from-image',
  });
  expect(source.upload).toMatchObject({
    kind: 'web',
    fileName: 'original.png',
    size: 33,
    mimeType: 'image/png',
  });
  source.dispose();
  expect(close).toHaveBeenCalledTimes(1);
});
it('does not decode unsupported, spoofed or oversized original images', async () => {
  const decode = vi.fn();
  vi.stubGlobal('createImageBitmap', decode);
  await expect(
    prepareSettingsImage(file(1200, 1200, 'image/jpeg'), 'spoof.jpg'),
  ).rejects.toThrow();
  await expect(
    prepareSettingsImage(file(4001, 4000), 'large.png'),
  ).rejects.toThrow();
  await expect(
    prepareSettingsImage(
      new Blob([new Uint8Array(5_242_881)], { type: 'image/png' }),
      'large.png',
    ),
  ).rejects.toThrow();
  expect(decode).not.toHaveBeenCalled();
});
it('propagates full decode failure and releases a bitmap with invalid decoded dimensions', async () => {
  const close = vi.fn();
  const decode = vi
    .fn()
    .mockRejectedValueOnce(new Error('cannot decode'))
    .mockResolvedValue({ width: 5000, height: 5000, close });
  vi.stubGlobal('createImageBitmap', decode);
  await expect(prepareSettingsImage(file(), 'corrupt.png')).rejects.toThrow(
    'cannot decode',
  );
  await expect(prepareSettingsImage(file(), 'unsafe.png')).rejects.toThrow();
  expect(close).toHaveBeenCalledTimes(1);
});
it('exports actual source pixels and revalidates encoded result dimensions', async () => {
  const close = vi.fn();
  vi.stubGlobal(
    'createImageBitmap',
    vi
      .fn()
      .mockResolvedValueOnce({ width: 1200, height: 1200, close })
      .mockResolvedValue({ width: 1200, height: 400, close }),
  );
  const draw = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: draw,
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(
    (callback) => callback(file(1200, 400)),
  );
  const source = await prepareSettingsImage(file(), 'source.png');
  const upload = await exportSettingsBanner(source, {
    originX: 0,
    originY: 400,
    width: 1200,
    height: 400,
  });
  expect(draw).toHaveBeenCalledWith(
    source.bitmap,
    0,
    400,
    1200,
    400,
    0,
    0,
    1200,
    400,
  );
  expect(upload).toMatchObject({ kind: 'web', mimeType: 'image/png' });
  expect(close).toHaveBeenCalledTimes(1);
  source.dispose();
});
it('fails safely when canvas encoding fails', async () => {
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn().mockResolvedValue({ width: 1200, height: 1200, close: vi.fn() }),
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(
    (callback) => callback(null),
  );
  const source = await prepareSettingsImage(file(), 'source.png');
  await expect(
    exportSettingsBanner(source, {
      originX: 0,
      originY: 400,
      width: 1200,
      height: 400,
    }),
  ).rejects.toThrow('exportar');
  source.dispose();
});
