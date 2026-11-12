import { useRef, useState } from 'react';
import {
  CUSTOM_EMOJI_MIME_TYPES,
  useActionToastResult,
  useCustomEmojis,
  type CustomEmoji,
  type CustomEmojiImage,
  type ServersAdapter,
} from '@discordia/shared';
import { useNavigationVisibility } from '../../core/useNavigationVisibility';
import './custom-emojis.css';

type Props = { serverId: string; adapter: ServersAdapter; active: boolean };
type Catalog = ReturnType<typeof useCustomEmojis>;

/** Every member can browse the catalog; upload/delete controls appear only when
 * Servers reports `can_manage` (CA4). Servers still rechecks every mutation.
 */
export function CustomEmojisPanel({ serverId, adapter, active }: Props) {
  const visible = useNavigationVisibility();
  const emojis = useCustomEmojis(
    serverId,
    adapter.customEmojis,
    active && visible,
  );
  useActionToastResult(
    emojis.acknowledged,
    emojis.acknowledged?.kind === 'deleted'
      ? 'Emoji eliminado.'
      : 'Emoji subido.',
  );
  const catalog = emojis.catalog;
  return (
    <section className="custom-emojis" aria-label="Emojis personalizados">
      <header>
        <h4>Emojis personalizados</h4>
        <p>
          Los miembros pueden usarlos en mensajes y reacciones. Eliminar un
          emoji no cambia los mensajes anteriores.
        </p>
      </header>
      {emojis.loading && !catalog && <p role="status">Cargando emojis…</p>}
      {emojis.error && (
        <div role="alert" className="custom-emojis-error">
          <p>{emojis.error}</p>
          <button type="button" onClick={() => void emojis.refresh()}>
            Reintentar
          </button>
        </div>
      )}
      {catalog && (
        <>
          <p className="custom-emojis-capacity" aria-live="polite">
            {catalog.emojis.length}/{catalog.capacity} emojis
          </p>
          {emojis.mutationError && (
            <p
              id={`custom-emoji-error-${serverId}`}
              role="alert"
              className="custom-emojis-error"
            >
              {emojis.mutationError}
            </p>
          )}
          {catalog.canManage && (
            <UploadForm serverId={serverId} emojis={emojis} />
          )}
          <EmojiList emojis={emojis} />
        </>
      )}
    </section>
  );
}

function UploadForm({
  serverId,
  emojis,
}: {
  serverId: string;
  emojis: Catalog;
}) {
  const [name, setName] = useState('');
  const [image, setImage] = useState<CustomEmojiImage>();
  const file = useRef<HTMLInputElement>(null);
  const full = emojis.catalog!.emojis.length >= emojis.catalog!.capacity;
  const disabled = emojis.pending || full;
  return (
    <form
      className="custom-emojis-form"
      onSubmit={(event) => {
        event.preventDefault();
        void emojis.upload(name.trim(), image).then((ok) => {
          if (!ok) return;
          setName('');
          setImage(undefined);
          if (file.current) file.current.value = '';
        });
      }}
    >
      <h5>Subir un emoji</h5>
      {full && (
        <p className="custom-emojis-hint">
          No quedan espacios libres. Eliminá un emoji para subir otro.
        </p>
      )}
      <label htmlFor={`custom-emoji-name-${serverId}`}>Nombre</label>
      <input
        id={`custom-emoji-name-${serverId}`}
        value={name}
        maxLength={32}
        placeholder="party_cat"
        disabled={disabled}
        aria-describedby={`custom-emoji-name-hint-${serverId} custom-emoji-error-${serverId}`}
        aria-invalid={Boolean(emojis.mutationError)}
        onChange={(event) => {
          setName(event.target.value);
          emojis.clearMutationError();
        }}
      />
      <small id={`custom-emoji-name-hint-${serverId}`}>
        Entre 2 y 32 letras, números o guiones bajos.
      </small>
      <label htmlFor={`custom-emoji-file-${serverId}`}>
        Imagen (PNG, WebP o GIF, hasta 5 MB)
      </label>
      <input
        ref={file}
        id={`custom-emoji-file-${serverId}`}
        type="file"
        accept={CUSTOM_EMOJI_MIME_TYPES.join(',')}
        disabled={disabled}
        onChange={(event) => {
          const selected = event.target.files?.[0];
          emojis.clearMutationError();
          setImage(
            selected && {
              kind: 'web',
              data: selected,
              fileName: selected.name,
              mimeType: selected.type,
              size: selected.size,
            },
          );
        }}
      />
      <button type="submit" disabled={disabled}>
        {emojis.pending ? 'Guardando…' : 'Subir emoji'}
      </button>
    </form>
  );
}

function EmojiList({ emojis }: { emojis: Catalog }) {
  const [confirming, setConfirming] = useState<CustomEmoji>();
  const catalog = emojis.catalog!;
  if (!catalog.emojis.length)
    return <p>Este servidor todavía no tiene emojis personalizados.</p>;
  return (
    <ul className="custom-emojis-list" aria-label="Emojis del servidor">
      {catalog.emojis.map((emoji) => (
        <li key={emoji.id}>
          <img src={emoji.imageUrl} alt="" width={32} height={32} />
          <span>:{emoji.name}:</span>
          {catalog.canManage &&
            (confirming?.id === emoji.id ? (
              <span className="custom-emojis-confirm" role="group">
                <span>¿Eliminar :{emoji.name}:?</span>
                <button
                  type="button"
                  className="danger"
                  disabled={emojis.pending}
                  onClick={() =>
                    void emojis
                      .remove(emoji)
                      .then(() => setConfirming(undefined))
                  }
                >
                  Confirmar
                </button>
                <button type="button" onClick={() => setConfirming(undefined)}>
                  Cancelar
                </button>
              </span>
            ) : (
              <button
                type="button"
                aria-label={`Eliminar :${emoji.name}:`}
                disabled={emojis.pending}
                onClick={() => setConfirming(emoji)}
              >
                Eliminar
              </button>
            ))}
        </li>
      ))}
    </ul>
  );
}
