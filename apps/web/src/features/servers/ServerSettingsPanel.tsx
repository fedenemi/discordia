import { ActionToast } from '../../components/ui/ActionToast';
import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  getActiveSession,
  subscribeToSession,
  useServerSettings,
  useServerMetadataSession,
  type ServersAdapter,
  type ServerDetail,
} from '@discordia/shared';
import { useSettingsImages } from './useSettingsImages';
import { BannerCropEditor } from './BannerCropEditor';
import './server-settings.css';

const loginKey = () => {
  const session = getActiveSession();
  return `${session?.identity.userId}/${session?.identity.sessionId}`;
};
type Props = { server: ServerDetail; adapter: ServersAdapter; active: boolean };
export function ServerSettingsPanel(props: Props) {
  const identity = useSyncExternalStore(subscribeToSession, loginKey, loginKey);
  return <SettingsEditor key={`${props.server.id}/${identity}`} {...props} />;
}
type Form = ReturnType<typeof useServerSettings>;

function SettingsEditor({ server, adapter, active }: Props) {
  const form = useServerSettings(
    server.id,
    adapter,
    server.canManageServerSettings === true,
  );
  const images = useSettingsImages(form, active);
  const disabled =
    form.pending || form.loading || form.requiresReload || !form.canManage;
  const reload = () => confirmSettingsReload(form, images);
  if (!form.canManage)
    return (
      <p role="alert">
        {form.error || 'No tenés permiso para editar este servidor.'}
      </p>
    );
  return (
    <section className="server-settings" aria-label="Configuración general">
      {form.loading && <p role="status">Cargando configuración…</p>}
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!images.busy) void form.save();
        }}
      >
        <SettingsFields
          form={form}
          images={images}
          disabled={disabled}
          serverId={server.id}
        />
        {form.error && <p role="alert">{form.error}</p>}
        {form.acknowledged && (
          <ActionToast message="Cambios guardados." tone="success" />
        )}
        <SettingsRefresh form={form} serverId={server.id} />
        <SettingsRecovery form={form} reload={reload} />
        {!form.baseline && !form.loading && (
          <button type="button" onClick={reload}>
            Reintentar lectura
          </button>
        )}
        <SettingsActions form={form} images={images} disabled={disabled} />
      </form>
      <SettingsCrop images={images} active={active} />
    </section>
  );
}

function SettingsImageField({
  field,
  form,
  disabled,
  choose,
}: {
  field: 'icon' | 'banner';
  form: Form;
  disabled: boolean;
  choose: (file?: File) => void;
}) {
  const operation = form.draft[field];
  const upload = operation.action === 'replace' ? operation.upload : undefined;
  const preview = useSettingsPreview(upload);
  const label = field === 'icon' ? 'Ícono' : 'Banner';
  const persisted =
    field === 'icon' ? form.baseline?.iconUrl : form.baseline?.bannerUrl;
  const url =
    operation.action === 'remove' ? undefined : (preview ?? persisted);
  return (
    <fieldset
      disabled={disabled}
      className={`settings-image settings-image--${field}`}
    >
      <legend>{label}</legend>
      {url ? (
        <img key={url} src={url} alt={`${label} del servidor`} />
      ) : (
        <p>Sin {label.toLowerCase()}</p>
      )}
      <SettingsFilePicker label={label} hasImage={!!url} choose={choose} />
      <div className="server-form-actions">
        <button type="button" onClick={() => form.setImage(field)}>
          Quitar {label.toLowerCase()}
        </button>
        {(operation.action !== 'keep' || form.errors[field]) && (
          <button type="button" onClick={() => form.discardImage(field)}>
            Descartar selección de {label.toLowerCase()}
          </button>
        )}
      </div>
      {form.errors[field] && <p role="alert">{form.errors[field]}</p>}
    </fieldset>
  );
}

function SettingsName({
  form,
  serverId,
  disabled,
}: {
  form: Form;
  serverId: string;
  disabled: boolean;
}) {
  return (
    <>
      <label htmlFor={`settings-name-${serverId}`}>Nombre del servidor</label>
      <input
        id={`settings-name-${serverId}`}
        value={form.draft.name}
        disabled={disabled}
        autoComplete="off"
        aria-invalid={!!form.errors.name}
        aria-describedby={
          form.errors.name ? `settings-name-error-${serverId}` : undefined
        }
        onChange={(event) => form.setName(event.target.value)}
      />
      {form.errors.name && (
        <p id={`settings-name-error-${serverId}`} role="alert">
          {form.errors.name}
        </p>
      )}
    </>
  );
}

function SettingsRecovery({
  form,
  reload,
}: {
  form: Form;
  reload: () => void;
}) {
  return (
    <>
      {form.requiresReload && (
        <div className="settings-recovery">
          <p>
            {form.uncertain
              ? 'El resultado del guardado es incierto. Consultá el estado; después recargá para iniciar otra edición.'
              : 'La configuración cambió. Recargá para revisar los valores actuales.'}
          </p>
          {form.uncertain && (
            <button
              type="button"
              disabled={form.loading || form.pending}
              onClick={() => {
                void form.reconcile();
              }}
            >
              Consultar estado
            </button>
          )}
          <button
            type="button"
            disabled={form.loading || form.pending}
            onClick={reload}
          >
            Cargar configuración vigente
          </button>
        </div>
      )}
    </>
  );
}

function SettingsRefresh({ form, serverId }: { form: Form; serverId: string }) {
  const { coordinator } = useServerMetadataSession();
  return (
    <>
      {form.refreshStale && (
        <p role="status">
          {form.acknowledged ? 'Los cambios se guardaron. ' : ''}La vista del
          servidor necesita actualizarse.
          <button type="button" onClick={() => coordinator?.retry(serverId)}>
            Reintentar vista
          </button>
        </p>
      )}
    </>
  );
}

function SettingsActions({
  form,
  images,
  disabled,
}: {
  form: Form;
  images: ReturnType<typeof useSettingsImages>;
  disabled: boolean;
}) {
  return (
    <>
      <div className="server-form-actions">
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            images.clear();
            form.cancel();
          }}
        >
          Cancelar
        </button>
        <button
          type="submit"
          className="servers-primary"
          disabled={form.saveDisabled || images.busy}
        >
          {form.pending ? 'Guardando…' : 'Guardar cambios'}
        </button>
      </div>
    </>
  );
}

function SettingsFilePicker({
  label,
  hasImage,
  choose,
}: {
  label: string;
  hasImage: boolean;
  choose: (file?: File) => void;
}) {
  return (
    <>
      <label className="settings-file">
        {hasImage
          ? `Cambiar ${label.toLowerCase()}`
          : `Elegir ${label.toLowerCase()}`}
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp"
          aria-label={`Elegir ${label.toLowerCase()}`}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            choose(file);
          }}
        />
      </label>
    </>
  );
}

function SettingsFields({
  form,
  images,
  disabled,
  serverId,
}: {
  form: Form;
  images: ReturnType<typeof useSettingsImages>;
  disabled: boolean;
  serverId: string;
}) {
  return (
    <>
      <SettingsName form={form} serverId={serverId} disabled={disabled} />
      {(['icon', 'banner'] as const).map((field) => (
        <SettingsImageField
          key={field}
          field={field}
          form={form}
          disabled={disabled || images.busy}
          choose={(file) => {
            void images.choose(field, file);
          }}
        />
      ))}
    </>
  );
}

function useSettingsPreview(
  upload: import('@discordia/shared').ServerIconUpload | undefined,
) {
  const [preview, setPreview] = useState<string>();
  useEffect(() => {
    if (upload?.kind !== 'web') {
      setPreview(undefined);
      return;
    }
    const url = URL.createObjectURL(upload.data);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [upload]);
  return preview;
}

function confirmSettingsReload(
  form: Form,
  images: ReturnType<typeof useSettingsImages>,
) {
  if (
    !form.dirty ||
    window.confirm('¿Descartar tus cambios y cargar la configuración actual?')
  ) {
    images.clear();
    void form.reload();
  }
}

function SettingsCrop({
  images,
  active,
}: {
  images: ReturnType<typeof useSettingsImages>;
  active: boolean;
}) {
  useEffect(() => {
    const input = document.querySelector<HTMLInputElement>(
      'input[aria-label="Elegir banner"]',
    );
    const hadCrop = !!images.cropSource;
    return () => {
      if (
        active &&
        hadCrop &&
        input?.isConnected &&
        input.getClientRects().length
      )
        input.focus();
    };
  }, [active, images.cropSource]);
  return (
    <>
      {images.cropSource && active && (
        <BannerCropEditor
          source={images.cropSource}
          busy={images.exporting}
          cancel={images.clear}
          apply={(crop) => {
            void images.apply(crop);
          }}
        />
      )}
    </>
  );
}
