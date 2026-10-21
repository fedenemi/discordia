import { useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  bannerRatioBounds,
  type BannerCrop,
  type useServerSettings,
} from '@discordia/shared';
import {
  prepareSettingsImage,
  exportSettingsBanner,
  type PreparedImage,
} from './settingsImages';
type Form = ReturnType<typeof useServerSettings>;
type View = {
  cropSource?: PreparedImage;
  choosing: boolean;
  exporting: boolean;
};

/** The image owner retires browser decoding/export independently of Shared saves.
 * A hidden section keeps its draft but cannot install late selection results.
 */
export function useSettingsImages(form: Form, active: boolean) {
  const owner = useMemo(
    () => new WebSettingsImages(form.setImage, form.rejectImage),
    [form.setImage, form.rejectImage],
  );
  const view = useSyncExternalStore(
    owner.subscribe,
    owner.snapshot,
    owner.snapshot,
  );
  useEffect(() => () => owner.dispose(), [owner]);
  useEffect(
    () => owner.activate(active && form.canManage && !form.requiresReload),
    [owner, active, form.canManage, form.requiresReload],
  );
  return {
    ...view,
    busy: view.choosing || !!view.cropSource,
    choose: owner.choose,
    apply: owner.apply,
    clear: owner.clear,
  };
}

/** Decoded bitmaps are borrowed only until apply/cancel. Late decoding disposes
 * its own result; already dispatched Shared saves retain their captured Blobs.
 */
class WebSettingsImages {
  private view: View = { choosing: false, exporting: false };
  private listeners = new Set<() => void>();
  private generation = 0;
  private active = false;
  constructor(
    private setImage: Form['setImage'],
    private rejectImage: Form['rejectImage'],
  ) {}
  snapshot = () => this.view;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(patch: Partial<View>) {
    this.view = { ...this.view, ...patch };
    this.listeners.forEach((listener) => listener());
  }
  activate(active: boolean) {
    this.active = active;
    if (!active) this.clear();
  }
  clear = () => {
    this.generation++;
    this.view.cropSource?.dispose();
    this.update({ cropSource: undefined, choosing: false, exporting: false });
  };
  dispose() {
    this.active = false;
    this.clear();
  }
  choose = async (field: 'icon' | 'banner', file?: File) => {
    if (!file || !this.active || this.view.choosing || this.view.cropSource)
      return;
    const current = ++this.generation;
    this.update({ choosing: true });
    try {
      const image = await prepareSettingsImage(file, file.name);
      if (current !== this.generation) {
        image.dispose();
        return;
      }
      if (field === 'icon') {
        this.setImage(field, image.upload);
        image.dispose();
      } else {
        try {
          bannerRatioBounds(image.bitmap.width, image.bitmap.height);
        } catch (error) {
          image.dispose();
          throw error;
        }
        this.update({ cropSource: image });
      }
    } catch (error) {
      if (current === this.generation)
        this.rejectImage(
          field,
          error instanceof Error
            ? error.message
            : 'No pudimos preparar la imagen.',
        );
    } finally {
      if (current === this.generation) this.update({ choosing: false });
    }
  };
  apply = async (crop: BannerCrop) => {
    if (!this.active || !this.view.cropSource || this.view.exporting) return;
    const current = this.generation;
    this.update({ exporting: true });
    try {
      const upload = await exportSettingsBanner(this.view.cropSource, crop);
      if (current === this.generation) {
        this.setImage('banner', upload);
        this.clear();
      }
    } catch (error) {
      if (current === this.generation) {
        this.rejectImage(
          'banner',
          error instanceof Error
            ? error.message
            : 'No pudimos exportar el recorte.',
        );
        this.clear();
      }
    } finally {
      if (current === this.generation) this.update({ exporting: false });
    }
  };
}
