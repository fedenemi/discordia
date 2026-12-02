import {
  bannerRatioBounds,
  inspectServerImage,
  useActionToastResult,
  useServerSettings,
  type BannerCrop,
} from '@discordia/shared';
import { useEffect, useState, type FormEvent } from 'react';

import { useServices } from '../../../../app/SignedIn';
import { Modal } from '../../../../design/overlays';
import { Button, Field, Skeleton } from '../../../../design/primitives';
import type { AdminSectionProps } from '../../ServerSettings';
import { BannerCropper } from './BannerCropper';
import { toUpload, type ImageSize } from './models';
import './general.css';

type Settings = ReturnType<typeof useServerSettings>;
type ImageField = 'icon' | 'banner';
type Pending = { file: File; url: string; size: ImageSize };

function failureText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * Cut the chosen region out of the original image, at full resolution. The
 * shared geometry only returns source pixels; producing the bytes is the
 * platform's job, here with a canvas.
 */
async function cutBanner(pending: Pending, crop: BannerCrop): Promise<Blob> {
  const bitmap = await createImageBitmap(pending.file);
  const canvas = document.createElement('canvas');
  canvas.width = crop.width;
  canvas.height = crop.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No pudimos recortar la imagen.');
  context.drawImage(
    bitmap,
    crop.originX,
    crop.originY,
    crop.width,
    crop.height,
    0,
    0,
    crop.width,
    crop.height,
  );
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new Error('No pudimos recortar.')),
      pending.file.type,
      0.92,
    ),
  );
}

/** Banner selection: validate the file, then hold it until it is cropped. */
function useBannerPicker(settings: Settings) {
  const [pending, setPending] = useState<Pending>();
  useEffect(
    () => () => {
      if (pending) URL.revokeObjectURL(pending.url);
    },
    [pending],
  );

  async function choose(file: File | undefined) {
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const info = inspectServerImage(bytes, file.type);
      // Throws when no crop of this image can meet the banner minimum.
      bannerRatioBounds(info.width, info.height);
      setPending({ file, url: URL.createObjectURL(file), size: info });
    } catch (error) {
      settings.rejectImage('banner', failureText(error, 'Imagen no válida.'));
    }
  }
  async function confirm(crop: BannerCrop) {
    if (!pending) return;
    try {
      const blob = await cutBanner(pending, crop);
      settings.setImage('banner', toUpload(blob, pending.file.name));
    } catch (error) {
      settings.rejectImage(
        'banner',
        failureText(error, 'No pudimos recortar.'),
      );
    }
    setPending(undefined);
  }
  return { pending, choose, confirm, cancel: () => setPending(undefined) };
}

const DRAFT_TEXT = {
  keep: '',
  replace: 'Imagen nueva lista para guardar.',
  remove: 'Se quita al guardar.',
} as const;

type ImageProps = {
  settings: Settings;
  field: ImageField;
  label: string;
  onFile: (file: File | undefined) => void;
};

function useDraftPreview(
  entry: Settings['draft'][ImageField],
): string | undefined {
  const data =
    entry.action === 'replace' && 'data' in entry.upload
      ? entry.upload.data
      : undefined;
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!(data instanceof Blob) || typeof URL.createObjectURL !== 'function') {
      setUrl(undefined);
      return;
    }
    const created = URL.createObjectURL(data);
    setUrl(created);
    return () => URL.revokeObjectURL(created);
  }, [data]);
  return url;
}

function ImageEditor({ settings, field, label, onFile }: ImageProps) {
  const current =
    field === 'icon'
      ? settings.baseline?.iconUrl
      : settings.baseline?.bannerUrl;
  const entry = settings.draft[field];
  const action = entry.action;
  const draftPreview = useDraftPreview(entry);
  const preview =
    action === 'remove'
      ? undefined
      : action === 'replace'
        ? draftPreview
        : current;
  return (
    <div className="overview__image">
      {preview ? (
        <img className={`overview__${field}`} src={preview} alt="" />
      ) : (
        <span className={`overview__${field}`} aria-hidden="true" />
      )}
      <Field
        label={label}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        error={settings.errors[field]}
        onChange={(event) => {
          onFile(event.target.files?.[0]);
          event.target.value = '';
        }}
      />
      <span className="general-meta" role="status">
        {DRAFT_TEXT[action]}
      </span>
      <div className="admin-toolbar">
        {action === 'keep' ? null : (
          <Button variant="ghost" onClick={() => settings.discardImage(field)}>
            Descartar cambio
          </Button>
        )}
        {current && action === 'keep' ? (
          <Button
            variant="ghost"
            onClick={() => settings.setImage(field, undefined)}
          >
            Quitar {field === 'icon' ? 'ícono' : 'banner'}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * A save that conflicted, or whose result is unknown, cannot simply be retried:
 * the user first has to see the current settings.
 */
function Recovery({ settings }: { settings: Settings }) {
  if (!settings.requiresReload) return null;
  return (
    <div className="general-notice" role="alert">
      {settings.uncertain
        ? 'No sabemos si el último guardado se aplicó.'
        : 'La configuración cambió mientras editabas.'}
      {settings.uncertain ? (
        <Button variant="ghost" onClick={() => void settings.reconcile()}>
          Consultar estado
        </Button>
      ) : null}
      <Button variant="ghost" onClick={() => void settings.reload()}>
        Cargar configuración vigente
      </Button>
    </div>
  );
}

type FormProps = {
  settings: Settings;
  banner: ReturnType<typeof useBannerPicker>;
};

function Images({ settings, banner }: FormProps) {
  return (
    <div className="overview__images">
      <ImageEditor
        settings={settings}
        field="icon"
        label="Ícono"
        onFile={(file) => {
          if (!file) return;
          settings.setImage('icon', toUpload(file, file.name));
        }}
      />
      <ImageEditor
        settings={settings}
        field="banner"
        label="Banner (entre 2:1 y 4:1)"
        onFile={(file) => void banner.choose(file)}
      />
    </div>
  );
}

function SaveBar({ settings }: { settings: Settings }) {
  return (
    <div className="admin-toolbar">
      <Button
        type="submit"
        busy={settings.pending}
        disabled={settings.saveDisabled}
      >
        Guardar cambios
      </Button>
      <Button
        variant="ghost"
        disabled={!settings.dirty && !settings.pending}
        onClick={settings.cancel}
      >
        {settings.pending ? 'Cancelar guardado' : 'Deshacer'}
      </Button>
    </div>
  );
}

function SettingsForm({ settings, banner }: FormProps) {
  return (
    <form
      className="admin-stack"
      noValidate
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void settings.save();
      }}
    >
      <Recovery settings={settings} />
      <Field
        label="Nombre del servidor"
        value={settings.draft.name}
        onChange={(event) => settings.setName(event.target.value)}
        error={settings.errors.name}
        maxLength={100}
      />
      <Images settings={settings} banner={banner} />
      {settings.error ? (
        <p className="admin-error" role="alert">
          {settings.error}
        </p>
      ) : null}
      {settings.refreshError ? (
        <p className="admin-hint">{settings.refreshError}</p>
      ) : null}
      <SaveBar settings={settings} />
      {banner.pending ? (
        <Modal title="Recortar banner" onClose={banner.cancel}>
          <BannerCropper
            src={banner.pending.url}
            size={banner.pending.size}
            onCancel={banner.cancel}
            onConfirm={(crop) => void banner.confirm(crop)}
          />
        </Modal>
      ) : null}
    </form>
  );
}

/** Name, icon and banner of the server. */
export function OverviewSection({ server }: AdminSectionProps) {
  const { servers } = useServices();
  const settings = useServerSettings(
    server.id,
    servers,
    server.canManageServerSettings === true,
  );
  const banner = useBannerPicker(settings);
  useActionToastResult(settings.acknowledged, 'Configuración guardada.');

  if (!settings.canManage) {
    return (
      <p className="admin-error" role="alert">
        {settings.error || 'No tenés permiso para editar este servidor.'}
      </p>
    );
  }
  if (!settings.baseline) {
    return settings.loading ? (
      <Skeleton width="50%" />
    ) : (
      <Recovery settings={settings} />
    );
  }
  return <SettingsForm settings={settings} banner={banner} />;
}
