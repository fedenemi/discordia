import { beforeEach, expect, it, vi } from 'vitest';
import {
  chooseSettingsImage,
  cropSettingsBanner,
  releaseSettingsCrop,
} from './mobileSettingsImages';
const media = vi.hoisted(() => ({
  pick: vi.fn(),
  render: vi.fn(),
  save: vi.fn(),
  crop: vi.fn(),
  releaseImage: vi.fn(),
  releaseContext: vi.fn(),
  remove: vi.fn(),
  bytes: vi.fn(),
  size: 33,
}));
vi.mock('./mobileServerIconPicker', () => ({ pickMobileServerIcon: media.pick }));
vi.mock('expo-file-system', () => ({
  File: class {
    exists = true;
    size = media.size;
    uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    bytes = media.bytes;
    delete() {
      media.remove(this.uri);
    }
  },
}));
vi.mock('expo-image-manipulator', () => ({
  SaveFormat: { PNG: 'png', JPEG: 'jpeg', WEBP: 'webp' },
  ImageManipulator: {
    manipulate: (uri: string) => ({
      renderAsync: () => media.render(uri),
      crop: media.crop,
      release: media.releaseContext,
    }),
  },
}));
const upload = {
  kind: 'native' as const,
  uri: 'file:///original.png',
  fileName: 'original.png',
  mimeType: 'image/png',
  size: 33,
};
function png(width = 1200, height = 1200) {
  const bytes = new Uint8Array(33);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  bytes.set([73, 72, 68, 82], 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}
beforeEach(() => {
  vi.clearAllMocks();
  media.size = 33;
  media.pick.mockResolvedValue(upload);
  media.bytes.mockResolvedValue(png());
  media.render.mockImplementation(async (uri: string) => ({
    width: 1200,
    height: uri.includes('crop') ? 400 : 1200,
    release: media.releaseImage,
    saveAsync: media.save,
  }));
  media.save.mockResolvedValue({ uri: 'file:///crop.png' });
});
it('borrows the original and releases native decode resources', async () => {
  await expect(chooseSettingsImage()).resolves.toEqual({
    upload,
    width: 1200,
    height: 1200,
  });
  expect(media.releaseImage).toHaveBeenCalledTimes(1);
  expect(media.releaseContext).toHaveBeenCalledTimes(1);
  expect(media.remove).not.toHaveBeenCalled();
});
it('makes no native decode after picker cancellation or invalid container', async () => {
  media.pick.mockResolvedValueOnce(undefined);
  await expect(chooseSettingsImage()).resolves.toBeUndefined();
  expect(media.render).not.toHaveBeenCalled();
  media.bytes.mockResolvedValue(new Uint8Array([1, 2, 3]));
  await expect(chooseSettingsImage()).rejects.toThrow();
  expect(media.render).not.toHaveBeenCalled();
});
it('rejects oversized sources before reading bytes and rejects decode failures safely', async () => {
  media.size = 5_242_881;
  await expect(chooseSettingsImage()).rejects.toThrow();
  expect(media.bytes).not.toHaveBeenCalled();
  media.size = 33;
  media.render.mockRejectedValue(new Error('decode failed'));
  await expect(chooseSettingsImage()).rejects.toThrow('decode failed');
  expect(media.releaseContext).toHaveBeenCalledTimes(1);
});
it('exports source coordinates into an owned file and validates final bounds', async () => {
  media.bytes.mockResolvedValue(png(1200, 400));
  const crop = { originX: 0, originY: 400, width: 1200, height: 400 };
  const result = await cropSettingsBanner({ upload, width: 1200, height: 1200 }, crop);
  expect(media.crop).toHaveBeenCalledWith(crop);
  expect(result).toMatchObject({
    kind: 'native',
    uri: 'file:///crop.png',
    mimeType: 'image/png',
    size: 33,
  });
  expect(media.remove).not.toHaveBeenCalled();
  await releaseSettingsCrop(result);
  expect(media.remove).toHaveBeenCalledWith('file:///crop.png');
});
it('deletes failed crop output and releases references without deleting originals', async () => {
  media.bytes.mockResolvedValue(png(600, 600));
  await expect(
    cropSettingsBanner(
      { upload, width: 1200, height: 1200 },
      { originX: 0, originY: 400, width: 1200, height: 400 },
    ),
  ).rejects.toThrow();
  expect(media.remove).toHaveBeenCalledWith('file:///crop.png');
  expect(media.remove).not.toHaveBeenCalledWith('file:///original.png');
  expect(media.releaseContext).toHaveBeenCalledTimes(1);
  expect(media.releaseImage).toHaveBeenCalledTimes(1);
});
