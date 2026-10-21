import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import {
  bannerRatioBounds,
  type BannerCrop,
  type ServerIconUpload,
  type useServerSettings,
} from '@discordia/shared';
import {
  chooseSettingsImage,
  cropSettingsBanner,
  releaseSettingsCrop,
  type NativePreparedImage,
} from '../../core/mobileSettingsImages';
import { ServerIconPickerError } from '../../core/mobileServerIconPicker';
type Form = ReturnType<typeof useServerSettings>;
type View = {
  source?: NativePreparedImage;
  busy: boolean;
  exporting: boolean;
  error: string;
};

/** Platform I/O has a resource lifetime separate from the Shared draft/save owner.
 * The observable owner fences completions synchronously on departure without
 * persisting picker data or changing the captured Shared mutation.
 */
export function useSettingsImages(form: Form, active: boolean) {
  const owner = useMemo(
    () => new NativeSettingsImages(form.setImage, form.rejectImage),
    [form.setImage, form.rejectImage],
  );
  const view = useSyncExternalStore(owner.subscribe, owner.snapshot, owner.snapshot);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', owner.background);
    return () => {
      subscription.remove();
      owner.dispose();
    };
  }, [owner]);
  useEffect(
    () => owner.activate(active && form.canManage && !form.requiresReload),
    [owner, active, form.canManage, form.requiresReload],
  );
  useEffect(
    () => owner.retain(form.draft, form.pending),
    [owner, form.draft, form.pending],
  );
  return {
    ...view,
    busy: view.busy || !!view.source,
    choose: owner.choose,
    apply: owner.apply,
    retire: owner.retire,
  };
}

/** Only exported files are owned. Chooser backgrounding is expected; background
 * outside the chooser retires crop work. Late exports delete their own file
 * rather than update a newer draft when native work could not be cancelled.
 */
class NativeSettingsImages {
  private view: View = { busy: false, exporting: false, error: '' };
  private listeners = new Set<() => void>();
  private owned = new Set<ServerIconUpload>();
  private generation = 0;
  private active = false;
  private choosing = false;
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
    this.listeners.forEach(listener => listener());
  }
  activate(active: boolean) {
    this.active = active;
    if (!active) this.retire();
  }
  retire = () => {
    this.generation++;
    this.choosing = false;
    this.update({ source: undefined, busy: false, exporting: false });
  };
  background = (state: string) => {
    if (state !== 'active' && !this.choosing) this.retire();
  };
  dispose() {
    this.active = false;
    this.retire();
    this.owned.forEach(releaseSettingsCrop);
    this.owned.clear();
  }
  retain(draft: Form['draft'], pending: boolean) {
    if (pending) return;
    const selected = [draft.icon, draft.banner].flatMap(op =>
      op.action === 'replace' ? [op.upload] : [],
    );
    for (const upload of this.owned)
      if (!selected.includes(upload)) {
        void releaseSettingsCrop(upload);
        this.owned.delete(upload);
      }
  }
  choose = async (field: 'icon' | 'banner') => {
    if (!this.active || this.view.busy || this.view.source) return;
    const current = ++this.generation;
    this.choosing = true;
    this.update({ busy: true, error: '' });
    try {
      const image = await chooseSettingsImage();
      if (current !== this.generation || !image) return;
      if (field === 'icon') this.setImage(field, image.upload);
      else {
        bannerRatioBounds(image.width, image.height);
        this.update({ source: image });
      }
    } catch (failure) {
      if (current !== this.generation) return;
      const message =
        failure instanceof Error ? failure.message : 'No pudimos preparar la imagen.';
      if (failure instanceof ServerIconPickerError && failure.code !== 'invalid_image')
        this.update({ error: message });
      else this.rejectImage(field, message);
    } finally {
      if (current === this.generation) {
        this.choosing = false;
        this.update({ busy: false });
      }
    }
  };
  apply = async (crop: BannerCrop) => {
    if (!this.active || !this.view.source || this.view.exporting) return;
    const current = this.generation;
    this.update({ exporting: true });
    try {
      const upload = await cropSettingsBanner(this.view.source, crop);
      if (current !== this.generation) {
        void releaseSettingsCrop(upload);
        return;
      }
      this.owned.add(upload);
      this.setImage('banner', upload);
      this.retire();
    } catch (failure) {
      if (current === this.generation) {
        this.rejectImage(
          'banner',
          failure instanceof Error ? failure.message : 'No pudimos preparar el recorte.',
        );
        this.retire();
      }
    } finally {
      if (current === this.generation) this.update({ exporting: false });
    }
  };
}
