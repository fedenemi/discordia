import {
  useActionToastResult,
  useCustomEmojis,
  useForbiddenWords,
  type CustomEmoji,
} from '@discordia/shared';
import { AnimatePresence, motion } from 'motion/react';
import { useState, type FormEvent } from 'react';

import { useServices } from '../../../../app/SignedIn';
import { Icon } from '../../../../design/icons';
import { popIn, spring } from '../../../../design/motion';
import { Button, Field, Skeleton } from '../../../../design/primitives';
import type { AdminSectionProps } from '../../ServerSettings';
import { toUpload } from './models';
import './general.css';

type Emojis = ReturnType<typeof useCustomEmojis>;

function EmojiUpload({ emojis }: { emojis: Emojis }) {
  const [name, setName] = useState('');
  const [file, setFile] = useState<File>();
  const [uploads, setUploads] = useState(0);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const image = file && toUpload(file, file.name);
    if (await emojis.upload(name, image)) {
      setName('');
      setFile(undefined);
      setUploads((count) => count + 1);
    }
  }
  return (
    <form className="admin-toolbar" noValidate onSubmit={(e) => void submit(e)}>
      <Field
        label="Nombre (sin espacios)"
        value={name}
        maxLength={32}
        onChange={(event) => {
          setName(event.target.value);
          emojis.clearMutationError();
        }}
      />
      <Field
        // Re-keyed after an upload so the browser clears the chosen file.
        key={uploads}
        label="Imagen (PNG, WebP o GIF)"
        type="file"
        accept="image/png,image/webp,image/gif"
        onChange={(event) => {
          setFile(event.target.files?.[0]);
          emojis.clearMutationError();
        }}
      />
      <Button type="submit" busy={emojis.pending}>
        Subir emoji
      </Button>
    </form>
  );
}

function EmojiTile({ emoji, emojis }: { emoji: CustomEmoji; emojis: Emojis }) {
  const [confirming, setConfirming] = useState(false);
  return (
    <motion.li
      variants={popIn}
      initial="hidden"
      animate="visible"
      exit="exit"
      layout
    >
      <img src={emoji.imageUrl} alt="" />
      <span>:{emoji.name}:</span>
      {!emojis.canManage ? null : confirming ? (
        <>
          <Button
            variant="danger"
            busy={emojis.pending}
            onClick={() => void emojis.remove(emoji)}
          >
            Borrar
          </Button>
          <Button
            variant="ghost"
            disabled={emojis.pending}
            onClick={() => setConfirming(false)}
          >
            Cancelar
          </Button>
        </>
      ) : (
        <button
          type="button"
          aria-label={`Eliminar :${emoji.name}:`}
          onClick={() => setConfirming(true)}
        >
          <Icon name="trash" size={14} />
        </button>
      )}
    </motion.li>
  );
}

/** The server's custom emojis: upload, see how many slots remain, delete. */
export function EmojisSection({ server }: AdminSectionProps) {
  const { servers } = useServices();
  const emojis = useCustomEmojis(server.id, servers.customEmojis);
  const catalog = emojis.catalog;
  if (!catalog) {
    return emojis.error ? (
      <p className="admin-error" role="alert">
        {emojis.error}{' '}
        <button
          type="button"
          className="auth__link"
          onClick={() => void emojis.refresh()}
        >
          Reintentar
        </button>
      </p>
    ) : (
      <Skeleton width="50%" />
    );
  }
  const used = catalog.emojis.length;
  return (
    <div className="admin-stack">
      <p className="admin-hint">
        {used} de {catalog.capacity} emojis usados.
      </p>
      <div className="capacity" aria-hidden="true">
        <motion.span
          animate={{
            scaleX: Math.min(
              1,
              catalog.capacity > 0 ? used / catalog.capacity : 0,
            ),
          }}
          transition={spring('smooth')}
        />
      </div>
      {emojis.canManage ? (
        <EmojiUpload emojis={emojis} />
      ) : (
        <p className="admin-hint">
          No tenés permiso para gestionar los emojis de este servidor.
        </p>
      )}
      {emojis.mutationError ? (
        <p className="admin-error" role="alert">
          {emojis.mutationError}
        </p>
      ) : null}
      <ul className="emoji-grid" aria-label="Emojis del servidor">
        <AnimatePresence initial={false}>
          {catalog.emojis.map((emoji) => (
            <EmojiTile key={emoji.id} emoji={emoji} emojis={emojis} />
          ))}
        </AnimatePresence>
      </ul>
    </div>
  );
}

type Words = ReturnType<typeof useForbiddenWords>;

/**
 * After a conflict or an unconfirmed save the list on the server may differ
 * from the draft. The user chooses explicitly: take the server's list, or
 * replace it with theirs.
 */
function WordsReview({ words }: { words: Words }) {
  if (!words.requiresReview) return null;
  return (
    <div className="general-notice" role="alert">
      {words.uncertain
        ? 'No sabemos si el último guardado se aplicó.'
        : 'La lista cambió mientras editabas.'}
      <Button
        variant="ghost"
        disabled={!words.current}
        onClick={words.useCurrent}
      >
        Usar la lista vigente
      </Button>
      <Button
        variant="danger"
        disabled={!words.current || words.pending}
        onClick={() => void words.saveDraftOverCurrent()}
      >
        Reemplazar con la mía
      </Button>
    </div>
  );
}

function WordChips({ words }: { words: Words }) {
  return (
    <ul className="word-chips" aria-label="Palabras prohibidas">
      <AnimatePresence initial={false}>
        {words.draft.map((word) => (
          <motion.li
            key={word}
            variants={popIn}
            initial="hidden"
            animate="visible"
            exit="exit"
            layout
          >
            {word}
            <button
              type="button"
              aria-label={`Quitar ${word}`}
              onClick={() => words.removeWord(word)}
            >
              <Icon name="close" size={12} />
            </button>
          </motion.li>
        ))}
      </AnimatePresence>
    </ul>
  );
}

function WordInput({ words }: { words: Words }) {
  const [input, setInput] = useState('');
  return (
    <form
      className="admin-toolbar"
      noValidate
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (words.addWord(input)) setInput('');
      }}
    >
      <Field
        label="Palabra nueva"
        value={input}
        maxLength={128}
        onChange={(event) => setInput(event.target.value)}
        error={words.inputError}
      />
      <Button type="submit" variant="ghost">
        Agregar
      </Button>
    </form>
  );
}

/** Words that messages in this server may not contain. */
export function WordsSection({ server }: AdminSectionProps) {
  const { servers } = useServices();
  const words = useForbiddenWords(
    server.id,
    servers,
    server.canManageForbiddenWords === true,
  );
  useActionToastResult(words.acknowledged, 'Lista guardada.');

  if (!words.available) {
    return (
      <p className="admin-error" role="alert">
        {words.error || 'No tenés permiso para administrar el filtro.'}
      </p>
    );
  }
  if (!words.baseline) return <Skeleton width="50%" />;
  return (
    <div className="admin-stack">
      <WordsReview words={words} />
      <WordInput words={words} />
      {words.draft.length === 0 ? (
        <p className="admin-hint">La lista está vacía.</p>
      ) : null}
      <WordChips words={words} />
      {words.error ? (
        <p className="admin-error" role="alert">
          {words.error}
        </p>
      ) : null}
      <div className="admin-toolbar">
        <Button
          busy={words.pending}
          disabled={words.saveDisabled}
          onClick={() => void words.save()}
        >
          Guardar lista
        </Button>
        {words.error ? (
          <Button variant="ghost" onClick={() => void words.refresh()}>
            Reintentar lista
          </Button>
        ) : null}
      </div>
    </div>
  );
}
