import { useServerSettings, type ServerImageOperation } from '@discordia/shared';
import { useState } from 'react';
import { Image, View } from 'react-native';

import { Icon } from '../../design/icons';
import { Avatar, Button, Field, LinkText, PressableScale } from '../../design/primitives';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import { cropBanner, pickImage, type PickedImage } from '../../platform/adminFiles';
import { serversAdapter } from '../../platform/services';
import { Heading, Hint, Notice, type AdminSectionProps } from './adminKit';
import { CENTERED_CROP, planBannerCrop, type CropControls } from './adminModel';

type Settings = ReturnType<typeof useServerSettings>;

/** What the image will be after saving: the staged pick, nothing, or the saved one. */
function stagedUri(operation: ServerImageOperation, saved?: string | null) {
  if (operation.action === 'remove') return undefined;
  if (operation.action !== 'replace') return saved ?? undefined;
  return operation.upload.kind === 'native' ? operation.upload.uri : undefined;
}

function IconEditor({ settings, readOnly }: { settings: Settings; readOnly: boolean }) {
  const { spacing } = useTheme();
  const operation = settings.draft.icon;
  const uri = stagedUri(operation, settings.baseline?.iconUrl);
  async function choose() {
    const picked = await pickImage('icono.jpg');
    if (picked) settings.setImage('icon', picked.upload);
  }
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
      <Avatar name={settings.draft.name || '?'} uri={uri} size={56} />
      {readOnly ? null : (
        <View style={{ gap: spacing.xs }}>
          <LinkText label="Elegir ícono" onPress={() => void choose()} />
          {uri ? (
            <LinkText label="Quitar ícono" onPress={() => settings.setImage('icon')} />
          ) : null}
          {operation.action !== 'keep' ? (
            <LinkText label="Deshacer" onPress={() => settings.discardImage('icon')} />
          ) : null}
        </View>
      )}
    </View>
  );
}

type StepperProps = {
  label: string;
  value: number;
  onChange: (value: number) => void;
};

/** One crop control: a position between 0 and 1 moved in tenths. */
function Stepper({ label, value, onChange }: StepperProps) {
  const { colors, radius, spacing } = useTheme();
  const step = (delta: number) =>
    onChange(Math.max(0, Math.min(1, Math.round((value + delta) * 10) / 10)));
  const button = {
    width: 36,
    height: 36,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    borderRadius: radius.md,
    backgroundColor: colors.surface3,
  };
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
      <Text style={{ flex: 1, color: colors.text }}>{label}</Text>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={`Menos ${label}`}
        onPress={() => step(-0.1)}
        style={button}>
        <Icon name="minus" size={16} color={colors.textStrong} />
      </PressableScale>
      <Text style={{ width: 40, textAlign: 'center', color: colors.textMuted }}>
        {Math.round(value * 100)}%
      </Text>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={`Más ${label}`}
        onPress={() => step(0.1)}
        style={button}>
        <Icon name="plus" size={16} color={colors.textStrong} />
      </PressableScale>
    </View>
  );
}

type CropperProps = {
  image: PickedImage;
  onUse: (controls: CropControls) => void;
  onCancel: () => void;
  busy: boolean;
};

/**
 * Frame the banner with four controls instead of gestures: shape (2:1 to 4:1),
 * zoom, and the horizontal and vertical position. The shared crop rules decide
 * the resulting rectangle; the summary line shows it in pixels.
 */
function BannerCropper({ image, onUse, onCancel, busy }: CropperProps) {
  const { colors, spacing } = useTheme();
  const [controls, setControls] = useState(CENTERED_CROP);
  const plan = planBannerCrop(image.width, image.height, controls);
  const set = (key: keyof CropControls) => (value: number) =>
    setControls(current => ({ ...current, [key]: value }));
  return (
    <View style={{ gap: spacing.sm }}>
      <Stepper label="Altura del banner" value={controls.shape} onChange={set('shape')} />
      <Stepper label="Acercar" value={controls.zoom} onChange={set('zoom')} />
      <Stepper label="Posición horizontal" value={controls.x} onChange={set('x')} />
      <Stepper label="Posición vertical" value={controls.y} onChange={set('y')} />
      {plan.ok ? (
        <Text style={{ color: colors.textMuted }}>
          Recorte de {plan.crop.width} × {plan.crop.height} px (proporción{' '}
          {plan.ratio.toFixed(1)}:1)
        </Text>
      ) : (
        <Notice text={plan.error} />
      )}
      <Button
        label="Usar este recorte"
        busy={busy}
        disabled={!plan.ok}
        onPress={() => onUse(controls)}
      />
      <Button variant="ghost" label="Cancelar" onPress={onCancel} />
    </View>
  );
}

function BannerPreview({ uri }: { uri?: string | null }) {
  const { radius } = useTheme();
  if (!uri) return <Hint text="Este servidor no tiene banner." />;
  return (
    <Image
      accessibilityLabel="Banner del servidor"
      source={{ uri }}
      style={{ width: '100%', aspectRatio: 3, borderRadius: radius.md }}
    />
  );
}

/** Pick, crop on the device and stage a banner; nothing is sent until saving. */
function BannerEditor({ settings, readOnly }: { settings: Settings; readOnly: boolean }) {
  const { spacing } = useTheme();
  const [picked, setPicked] = useState<PickedImage>();
  const [busy, setBusy] = useState(false);
  const operation = settings.draft.banner;
  const uri = stagedUri(operation, settings.baseline?.bannerUrl);

  async function use(controls: CropControls) {
    if (!picked) return;
    const plan = planBannerCrop(picked.width, picked.height, controls);
    if (!plan.ok) return;
    setBusy(true);
    try {
      settings.setImage('banner', await cropBanner(picked, plan.crop));
      setPicked(undefined);
    } catch {
      settings.rejectImage('banner', 'No pudimos recortar la imagen.');
    } finally {
      setBusy(false);
    }
  }

  if (picked) {
    return (
      <BannerCropper
        image={picked}
        busy={busy}
        onUse={controls => void use(controls)}
        onCancel={() => setPicked(undefined)}
      />
    );
  }
  return (
    <View style={{ gap: spacing.sm }}>
      <BannerPreview uri={uri} />
      {readOnly ? null : (
        <>
          <LinkText
            label="Elegir banner"
            onPress={() => void pickImage('banner.jpg').then(setPicked)}
          />
          {uri ? (
            <LinkText label="Quitar banner" onPress={() => settings.setImage('banner')} />
          ) : null}
          {operation.action !== 'keep' ? (
            <LinkText label="Deshacer" onPress={() => settings.discardImage('banner')} />
          ) : null}
        </>
      )}
    </View>
  );
}

/** Recovery actions after a conflict or an unconfirmed save. */
function Recovery({ settings }: { settings: Settings }) {
  if (!settings.conflict && !settings.uncertain && !settings.requiresReload) return null;
  return (
    <>
      <Hint
        text={
          settings.uncertain
            ? 'No pudimos confirmar el guardado. Consultá el estado antes de volver a guardar.'
            : 'La configuración cambió en otro lugar. Recargala antes de guardar.'
        }
      />
      <Button
        variant="ghost"
        label={settings.uncertain ? 'Consultar estado' : 'Cargar configuración vigente'}
        onPress={() =>
          void (settings.uncertain ? settings.reconcile() : settings.reload())
        }
      />
    </>
  );
}

/**
 * Server name, icon and banner. The shared editor owns validation, the version
 * sent with each save, and what is allowed after a conflict or an uncertain
 * result; this screen only binds its fields and the two image pickers.
 */
export function GeneralSection({ detail, onNavigationChanged }: AdminSectionProps) {
  const settings = useServerSettings(
    detail.id,
    serversAdapter,
    detail.canManageServerSettings === true,
  );
  if (settings.loading && !settings.baseline) return <Hint text="Cargando…" />;
  if (!settings.baseline) {
    return (
      <Notice
        text={settings.error || 'No pudimos cargar la configuración.'}
        onRetry={() => void settings.reload()}
      />
    );
  }
  const readOnly = !settings.canManage;
  return (
    <>
      {readOnly ? <Hint text="No tenés permiso para editar este servidor." /> : null}
      <Field
        label="Nombre del servidor"
        value={settings.draft.name}
        editable={!readOnly}
        onChangeText={settings.setName}
        error={settings.errors.name}
        maxLength={100}
      />
      <Heading text="Ícono" />
      <IconEditor settings={settings} readOnly={readOnly} />
      <Notice text={settings.errors.icon} />
      <Heading text="Banner" />
      <BannerEditor settings={settings} readOnly={readOnly} />
      <Notice text={settings.errors.banner} />
      <Notice text={settings.error || settings.refreshError} />
      <Recovery settings={settings} />
      <Button
        label="Guardar cambios"
        busy={settings.pending}
        disabled={settings.saveDisabled}
        onPress={() => void Promise.resolve(settings.save()).then(onNavigationChanged)}
      />
      {settings.dirty ? (
        <Button variant="ghost" label="Descartar cambios" onPress={settings.cancel} />
      ) : null}
    </>
  );
}
