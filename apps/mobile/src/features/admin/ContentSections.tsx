import {
  useCustomEmojis,
  useForbiddenWords,
  type CustomEmoji,
  type ServerIconUpload,
} from '@discordia/shared';
import { useState } from 'react';
import { Image, View } from 'react-native';

import { Button, Field, LinkText } from '../../design/primitives';
import { useTheme } from '../../design/theme';
import { pickImage } from '../../platform/adminFiles';
import { serversAdapter } from '../../platform/services';
import { Heading, Hint, Notice, Row, type AdminSectionProps } from './adminKit';

type Words = ReturnType<typeof useForbiddenWords>;

/** After someone else changed the list: keep theirs or save ours over it. */
function WordsReview({ words }: { words: Words }) {
  if (!words.requiresReview) return null;
  return (
    <>
      <Hint text="La lista cambió en otro lugar mientras la editabas." />
      <Button variant="ghost" label="Usar la lista actual" onPress={words.useCurrent} />
      <Button
        variant="ghost"
        label="Guardar la mía igual"
        onPress={() => void words.saveDraftOverCurrent()}
      />
    </>
  );
}

/**
 * Words the server refuses in messages. Edits stay in a local draft until
 * saved; the shared editor sends the version it started from, so a concurrent
 * change is surfaced for review instead of being overwritten.
 */
export function WordsSection({ detail }: AdminSectionProps) {
  const words = useForbiddenWords(
    detail.id,
    serversAdapter,
    detail.canManageForbiddenWords === true,
  );
  const [input, setInput] = useState('');
  if (!words.available) {
    return <Hint text="No tenés permiso para ver las palabras prohibidas." />;
  }
  function add() {
    words.addWord(input);
    setInput('');
  }
  return (
    <>
      <Field
        label="Palabra o frase"
        value={input}
        onChangeText={setInput}
        error={words.inputError}
        autoCapitalize="none"
        onSubmitEditing={add}
      />
      <Button variant="ghost" label="Agregar" disabled={!input.trim()} onPress={add} />
      <Heading text={`Lista (${words.draft.length})`} />
      {words.loading ? <Hint text="Cargando…" /> : null}
      {!words.loading && words.draft.length === 0 ? (
        <Hint text="No hay palabras prohibidas." />
      ) : null}
      {words.draft.map((word, index) => (
        <Row key={word} index={index} title={word}>
          <LinkText label="Quitar" onPress={() => words.removeWord(word)} />
        </Row>
      ))}
      <Notice text={words.error} onRetry={() => void words.refresh()} />
      <WordsReview words={words} />
      <Button
        label="Guardar lista"
        busy={words.pending}
        disabled={words.saveDisabled}
        onPress={() => void words.save()}
      />
    </>
  );
}

type Emojis = ReturnType<typeof useCustomEmojis>;

function UploadEmoji({ emojis }: { emojis: Emojis }) {
  const [name, setName] = useState('');
  const [image, setImage] = useState<ServerIconUpload>();
  const invalid = name || image ? emojis.validateUpload(name, image) : undefined;
  async function upload() {
    if (await emojis.upload(name, image)) {
      setName('');
      setImage(undefined);
    }
  }
  return (
    <>
      <Field
        label="Nombre (letras, números y _)"
        value={name}
        onChangeText={setName}
        autoCapitalize="none"
        maxLength={32}
        error={invalid}
      />
      <LinkText
        label={image ? `Imagen: ${image.fileName}` : 'Elegir imagen'}
        onPress={() =>
          void pickImage('emoji.png').then(picked => picked && setImage(picked.upload))
        }
      />
      <Button
        label="Subir emoji"
        busy={emojis.pending}
        disabled={!name || !image || Boolean(invalid)}
        onPress={() => void upload()}
      />
    </>
  );
}

function EmojiRow({
  emoji,
  index,
  emojis,
}: {
  emoji: CustomEmoji;
  index: number;
  emojis: Emojis;
}) {
  const { radius } = useTheme();
  return (
    <Row index={index} title={`:${emoji.name}:`}>
      <Image
        accessibilityIgnoresInvertColors
        source={{ uri: emoji.imageUrl }}
        style={{ width: 28, height: 28, borderRadius: radius.sm }}
      />
      {emojis.canManage ? (
        <LinkText label="Eliminar" onPress={() => void emojis.remove(emoji)} />
      ) : null}
    </Row>
  );
}

/** The server's own emojis, up to the capacity the server reports. */
export function EmojisSection({ detail }: AdminSectionProps) {
  const { spacing } = useTheme();
  const emojis = useCustomEmojis(detail.id, serversAdapter.customEmojis);
  const catalog = emojis.catalog;
  if (!catalog) {
    return emojis.loading ? (
      <Hint text="Cargando…" />
    ) : (
      <Notice
        text={emojis.error || 'No pudimos cargar los emojis.'}
        onRetry={() => void emojis.refresh()}
      />
    );
  }
  return (
    <>
      {emojis.canManage ? <UploadEmoji emojis={emojis} /> : null}
      <Notice text={emojis.mutationError} />
      <Heading text={`Emojis (${catalog.emojis.length} de ${catalog.capacity})`} />
      {catalog.emojis.length === 0 ? <Hint text="Todavía no hay emojis." /> : null}
      <View style={{ gap: spacing.xs }}>
        {catalog.emojis.map((emoji, index) => (
          <EmojiRow key={emoji.id} emoji={emoji} index={index} emojis={emojis} />
        ))}
      </View>
    </>
  );
}
