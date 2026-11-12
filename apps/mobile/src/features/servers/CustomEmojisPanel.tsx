import { ActivityTextInput as TextInput } from '../../components/ui/ActivityTextInput';
import { useEffect, useRef, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import {
  useActionToastResult,
  useCustomEmojis,
  validateCustomEmojiImage,
  type CustomEmoji,
  type CustomEmojiImage,
  type ServersAdapter,
} from '@discordia/shared';
import {
  pickMobileServerIcon,
  ServerIconPickerError,
} from '../../core/mobileServerIconPicker';
import { useVoicePresenceVisibility } from './useVoicePresenceVisibility';
import { ServerButton } from './ServerControls';
import { admin } from './AdministrationUI';
import { styles } from './styles';
import { theme } from '../../components/ui/theme';

type Props = { serverId: string; adapter: ServersAdapter; active: boolean };
type Catalog = ReturnType<typeof useCustomEmojis>;

/** Members can browse; upload/delete appear only when Servers reports
 * `can_manage` (CA4). Servers still authorizes and validates every mutation.
 */
export function CustomEmojisPanel({ serverId, adapter, active }: Props) {
  const visible = useVoicePresenceVisibility(active);
  const emojis = useCustomEmojis(serverId, adapter.customEmojis, active && visible);
  useActionToastResult(
    emojis.acknowledged,
    emojis.acknowledged?.kind === 'deleted' ? 'Emoji eliminado.' : 'Emoji subido.',
  );
  const catalog = emojis.catalog;
  return (
    <View style={panel.card} accessibilityLabel="Emojis personalizados">
      <Text accessibilityRole="header" style={styles.subtitle}>
        Emojis personalizados
      </Text>
      <Text style={styles.text}>
        Los miembros pueden usarlos en mensajes y reacciones. Eliminar un emoji no cambia
        los mensajes anteriores.
      </Text>
      {emojis.loading && !catalog && (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          Cargando emojis…
        </Text>
      )}
      {!!emojis.error && (
        <>
          <Text accessibilityRole="alert" style={styles.error}>
            {emojis.error}
          </Text>
          <ServerButton title="Reintentar" onPress={() => void emojis.refresh()} />
        </>
      )}
      {catalog && (
        <>
          <Text accessibilityLiveRegion="polite" style={admin.muted}>
            {catalog.emojis.length}/{catalog.capacity} emojis
          </Text>
          {!!emojis.mutationError && (
            <Text accessibilityRole="alert" style={styles.error}>
              {emojis.mutationError}
            </Text>
          )}
          {catalog.canManage && <UploadForm emojis={emojis} />}
          <EmojiList emojis={emojis} />
        </>
      )}
    </View>
  );
}

/** Native picking can outlive the form; a retired attempt never selects a file. */
function useEmojiImagePicker(clearError: () => void) {
  const [image, setImage] = useState<CustomEmojiImage>();
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState('');
  const attempt = useRef(0);
  useEffect(
    () => () => {
      attempt.current += 1;
    },
    [],
  );
  async function choose() {
    const current = ++attempt.current;
    setChoosing(true);
    setError('');
    clearError();
    try {
      const selected = await pickMobileServerIcon({
        validate: validateCustomEmojiImage,
      });
      if (current === attempt.current && selected) setImage(selected);
    } catch (failure) {
      if (current !== attempt.current) return;
      setError(
        failure instanceof ServerIconPickerError
          ? failure.message
          : 'No pudimos preparar la imagen seleccionada.',
      );
    } finally {
      if (current === attempt.current) setChoosing(false);
    }
  }
  return { image, setImage, choosing, error, choose };
}

function UploadForm({ emojis }: { emojis: Catalog }) {
  const [name, setName] = useState('');
  const picker = useEmojiImagePicker(emojis.clearMutationError);
  const full = emojis.catalog!.emojis.length >= emojis.catalog!.capacity;
  const disabled = emojis.pending || picker.choosing || full;
  return (
    <View style={panel.form}>
      <Text accessibilityRole="header" style={styles.fieldLabel}>
        Subir un emoji
      </Text>
      {full && (
        <Text style={styles.text}>
          No quedan espacios libres. Eliminá un emoji para subir otro.
        </Text>
      )}
      <Text style={styles.fieldLabel}>Nombre</Text>
      <TextInput
        accessibilityLabel="Nombre del emoji"
        accessibilityHint="Entre 2 y 32 letras, números o guiones bajos"
        value={name}
        maxLength={32}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder="party_cat"
        placeholderTextColor="#A6A6B8"
        editable={!disabled}
        onChangeText={value => {
          setName(value);
          emojis.clearMutationError();
        }}
        style={styles.input}
      />
      <Text style={admin.muted}>Imagen PNG, WebP o GIF, hasta 5 MB.</Text>
      {picker.image && (
        <View style={panel.row}>
          {picker.image.kind === 'native' && (
            <Image source={{ uri: picker.image.uri }} style={panel.image} />
          )}
          <Text style={panel.name}>{picker.image.fileName}</Text>
        </View>
      )}
      {!!picker.error && (
        <Text accessibilityRole="alert" style={styles.error}>
          {picker.error}
        </Text>
      )}
      <ServerButton
        title={picker.choosing ? 'Abriendo galería…' : 'Elegir imagen'}
        disabled={disabled}
        onPress={() => void picker.choose()}
      />
      <ServerButton
        title={emojis.pending ? 'Guardando…' : 'Subir emoji'}
        primary
        disabled={disabled}
        onPress={() =>
          void emojis.upload(name.trim(), picker.image).then(ok => {
            if (!ok) return;
            setName('');
            picker.setImage(undefined);
          })
        }
      />
    </View>
  );
}

function EmojiList({ emojis }: { emojis: Catalog }) {
  const [confirming, setConfirming] = useState<CustomEmoji>();
  const catalog = emojis.catalog!;
  if (!catalog.emojis.length)
    return (
      <Text style={styles.text}>
        Este servidor todavía no tiene emojis personalizados.
      </Text>
    );
  return (
    <View accessibilityLabel="Emojis del servidor">
      {catalog.emojis.map(emoji => (
        <View key={emoji.id} style={panel.row}>
          <Image
            source={{ uri: emoji.imageUrl }}
            style={panel.image}
            accessibilityIgnoresInvertColors
          />
          <Text style={panel.name}>:{emoji.name}:</Text>
          {catalog.canManage &&
            (confirming?.id === emoji.id ? (
              <View style={panel.confirm}>
                <Text style={styles.text}>¿Eliminar :{emoji.name}:?</Text>
                <ServerButton
                  title="Confirmar"
                  destructive
                  disabled={emojis.pending}
                  onPress={() =>
                    void emojis.remove(emoji).then(() => setConfirming(undefined))
                  }
                />
                <ServerButton title="Cancelar" onPress={() => setConfirming(undefined)} />
              </View>
            ) : (
              <ServerButton
                title="Eliminar"
                accessibilityLabel={`Eliminar :${emoji.name}:`}
                disabled={emojis.pending}
                onPress={() => setConfirming(emoji)}
              />
            ))}
        </View>
      ))}
    </View>
  );
}

const panel = StyleSheet.create({
  card: {
    gap: 12,
    padding: 16,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 16,
    backgroundColor: theme.colors.surface,
  },
  form: { gap: 8 },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderColor: theme.colors.border,
  },
  image: { width: 32, height: 32, resizeMode: 'contain' },
  name: { color: theme.colors.text, flex: 1, flexWrap: 'wrap' },
  confirm: { flexBasis: '100%', gap: 8 },
});
