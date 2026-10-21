import { useEffect, useSyncExternalStore } from 'react';
import { AccessibilityInfo, Alert, Image, Text, TextInput, View } from 'react-native';
import {
  getActiveSession,
  subscribeToSession,
  useServerSettings,
  useServerMetadataSession,
  type ServerDetail,
  type ServersAdapter,
} from '@discordia/shared';
import { useSettingsImages } from './useSettingsImages';
import { BannerCropEditor } from './BannerCropEditor';
import { ServerButton } from './ServerControls';
import { admin } from './AdministrationUI';
import { styles } from './styles';
type Props = { server: ServerDetail; adapter: ServersAdapter; active: boolean };
type Form = ReturnType<typeof useServerSettings>;
const loginKey = () => {
  const session = getActiveSession();
  return `${session?.identity.userId}/${session?.identity.sessionId}`;
};
export function ServerSettingsPanel(props: Props) {
  const identity = useSyncExternalStore(subscribeToSession, loginKey, loginKey);
  return <SettingsEditor key={`${props.server.id}/${identity}`} {...props} />;
}

function SettingsEditor({ server, adapter, active }: Props) {
  const form = useServerSettings(
    server.id,
    adapter,
    server.canManageServerSettings === true,
  );
  const images = useSettingsImages(form, active);
  const disabled = form.pending || form.loading || form.requiresReload || !form.canManage;
  const reload = () => confirmSettingsReload(form, images);

  if (!form.canManage)
    return (
      <Text accessibilityRole="alert" style={styles.error}>
        {form.error || 'No tenés permiso para editar este servidor.'}
      </Text>
    );
  return (
    <View style={{ gap: 12 }}>
      {form.loading && (
        <Text accessibilityLiveRegion="polite" style={admin.muted}>
          Cargando configuración…
        </Text>
      )}
      <SettingsFields form={form} images={images} disabled={disabled} />
      <SettingsStatus form={form} images={images} />
      <SettingsRefresh form={form} serverId={server.id} />
      <SettingsRecovery form={form} reload={reload} />
      {!form.baseline && !form.loading && (
        <ServerButton title="Reintentar lectura" onPress={reload} />
      )}
      <SettingsActions form={form} images={images} disabled={disabled} />
      {images.source && active && (
        <BannerCropEditor
          source={images.source}
          busy={images.exporting}
          cancel={images.retire}
          apply={crop => {
            void images.apply(crop);
          }}
        />
      )}
    </View>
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
  choose: () => void;
}) {
  const operation = form.draft[field];
  const upload = operation.action === 'replace' ? operation.upload : undefined;
  const label = field === 'icon' ? 'Ícono' : 'Banner';
  const persisted = field === 'icon' ? form.baseline?.iconUrl : form.baseline?.bannerUrl;
  const uri =
    operation.action === 'remove'
      ? undefined
      : upload?.kind === 'native'
        ? upload.uri
        : persisted;
  return (
    <View
      style={{
        gap: 8,
        borderWidth: 1,
        borderColor: '#2c3044',
        borderRadius: 12,
        padding: 12,
      }}>
      <Text style={styles.text}>{label}</Text>
      <SettingsImagePreview uri={uri} field={field} label={label} />
      <SettingsImageActions
        field={field}
        form={form}
        disabled={disabled}
        choose={choose}
        label={label}
        hasImage={!!uri}
      />
      {form.errors[field] && (
        <Text accessibilityRole="alert" style={styles.error}>
          {form.errors[field]}
        </Text>
      )}
    </View>
  );
}

function SettingsName({ form, disabled }: { form: Form; disabled: boolean }) {
  return (
    <>
      <Text style={styles.text}>Nombre del servidor</Text>
      <TextInput
        accessibilityLabel="Nombre del servidor"
        value={form.draft.name}
        editable={!disabled}
        style={styles.input}
        onChangeText={form.setName}
      />
      {form.errors.name && (
        <Text accessibilityRole="alert" style={styles.error}>
          {form.errors.name}
        </Text>
      )}
    </>
  );
}

function SettingsRecovery({ form, reload }: { form: Form; reload: () => void }) {
  return (
    <>
      {form.requiresReload && (
        <View style={{ gap: 8 }}>
          <Text style={styles.text}>
            {form.uncertain
              ? 'El resultado del guardado es incierto. Consultá el estado; después recargá para iniciar otra edición.'
              : 'La configuración cambió. Recargá para revisar los valores actuales.'}
          </Text>
          {form.uncertain && (
            <ServerButton
              title="Consultar estado"
              disabled={form.loading || form.pending}
              onPress={() => {
                void form.reconcile();
              }}
            />
          )}
          <ServerButton
            title="Recargar configuración"
            disabled={form.loading || form.pending}
            onPress={reload}
          />
        </View>
      )}
    </>
  );
}

function SettingsRefresh({ form, serverId }: { form: Form; serverId: string }) {
  const { coordinator } = useServerMetadataSession();
  return (
    <>
      {form.refreshStale && (
        <View>
          <Text style={admin.muted}>
            {form.acknowledged ? 'Los cambios se guardaron. ' : ''}La vista del servidor
            necesita actualizarse.
          </Text>
          <ServerButton
            title="Actualizar vista"
            onPress={() => coordinator?.retry(serverId)}
          />
        </View>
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
      <View style={admin.wrap}>
        <ServerButton
          title="Cancelar"
          disabled={disabled}
          onPress={() => {
            images.retire();
            form.cancel();
          }}
        />
        <ServerButton
          title={form.pending ? 'Guardando…' : 'Guardar cambios'}
          primary
          disabled={form.saveDisabled || images.busy}
          onPress={() => {
            void form.save();
          }}
        />
      </View>
    </>
  );
}

function SettingsImageActions({
  field,
  form,
  disabled,
  choose,
  label,
  hasImage,
}: {
  field: 'icon' | 'banner';
  form: Form;
  disabled: boolean;
  choose: () => void;
  label: string;
  hasImage: boolean;
}) {
  const operation = form.draft[field];
  return (
    <>
      <View style={admin.wrap}>
        <ServerButton
          title={`${hasImage ? 'Cambiar' : 'Elegir'} ${label.toLowerCase()}`}
          disabled={disabled}
          onPress={choose}
        />
        <ServerButton
          title={`Quitar ${label.toLowerCase()}`}
          disabled={disabled}
          onPress={() => form.setImage(field)}
        />
        {(operation.action !== 'keep' || form.errors[field]) && (
          <ServerButton
            title={`Descartar selección de ${label.toLowerCase()}`}
            disabled={disabled}
            onPress={() => form.discardImage(field)}
          />
        )}
      </View>
    </>
  );
}

function confirmSettingsReload(form: Form, images: ReturnType<typeof useSettingsImages>) {
  const perform = () => {
    images.retire();
    void form.reload();
  };
  if (form.dirty)
    Alert.alert(
      'Recargar configuración',
      '¿Descartar tus cambios y cargar la configuración actual?',
      [
        { text: 'Seguir editando', style: 'cancel' },
        { text: 'Descartar y recargar', style: 'destructive', onPress: perform },
      ],
    );
  else perform();
}

function SettingsFields({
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
      <SettingsName form={form} disabled={disabled} />
      {(['icon', 'banner'] as const).map(field => (
        <SettingsImageField
          key={field}
          field={field}
          form={form}
          disabled={disabled || images.busy}
          choose={() => {
            void images.choose(field);
          }}
        />
      ))}
    </>
  );
}

function SettingsStatus({
  form,
  images,
}: {
  form: Form;
  images: ReturnType<typeof useSettingsImages>;
}) {
  useEffect(() => {
    if (form.acknowledged)
      AccessibilityInfo.announceForAccessibility('Cambios guardados.');
  }, [form.acknowledged]);
  return (
    <>
      {images.error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {images.error}
        </Text>
      )}
      {form.error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {form.error}
        </Text>
      )}
      {form.acknowledged && (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          Cambios guardados.
        </Text>
      )}
    </>
  );
}

function SettingsImagePreview({
  uri,
  field,
  label,
}: {
  uri?: string;
  field: 'icon' | 'banner';
  label: string;
}) {
  return (
    <>
      {uri ? (
        <Image
          source={{ uri }}
          accessibilityLabel={`${label} del servidor`}
          style={
            field === 'icon'
              ? { width: 96, height: 96, borderRadius: 12 }
              : { width: '100%', height: 128 }
          }
          resizeMode="contain"
        />
      ) : (
        <Text style={admin.muted}>Sin {label.toLowerCase()}</Text>
      )}
    </>
  );
}
