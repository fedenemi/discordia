import { useState, useSyncExternalStore } from 'react';
import {
  getActiveSession,
  subscribeToSession,
  useActionToastResult,
  useForbiddenWords,
  type ServersAdapter,
} from '@discordia/shared';
import { useNavigationVisibility } from '../../core/useNavigationVisibility';
import './forbidden-words.css';

const login = () => {
  const session = getActiveSession();
  return `${session?.identity.userId}/${session?.identity.sessionId}`;
};
type Props = {
  serverId: string;
  adapter: ServersAdapter;
  allowed: boolean;
  active: boolean;
};
export function ForbiddenWordsPanel(props: Props) {
  const identity = useSyncExternalStore(subscribeToSession, login, login);
  return (
    <Editor key={`${props.serverId}/${identity}/${props.allowed}`} {...props} />
  );
}
function Editor({ serverId, adapter, allowed, active }: Props) {
  const visible = useNavigationVisibility();
  const form = useForbiddenWords(serverId, adapter, allowed, active && visible);
  const [word, setWord] = useState('');
  useActionToastResult(form.acknowledged, 'Palabras prohibidas guardadas.');
  if (!allowed) return null;
  const disabled =
    !form.available || !form.baseline || form.loading || form.pending;
  return (
    <section className="forbidden-words" aria-label="Palabras prohibidas">
      <header>
        <h4>Palabras prohibidas</h4>
        <p>
          Los mensajes que contengan estas palabras se rechazan. Los cambios se
          aplican al guardar.
        </p>
      </header>
      {form.loading && <p role="status">Cargando lista…</p>}
      {form.error && (
        <p role="alert" className="forbidden-words-error">
          {form.error}
        </p>
      )}
      {form.available && !form.baseline && !form.loading && (
        <button type="button" onClick={() => void form.refresh()}>
          Reintentar lectura
        </button>
      )}
      {form.baseline && (
        <>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (form.addWord(word)) setWord('');
            }}
          >
            <label htmlFor={`forbidden-word-${serverId}`}>
              Agregar una palabra
            </label>
            <div className="forbidden-words-entry">
              <input
                id={`forbidden-word-${serverId}`}
                value={word}
                onChange={(event) => setWord(event.target.value)}
                disabled={disabled}
                aria-invalid={!!form.inputError}
                aria-describedby={
                  form.inputError ? `forbidden-error-${serverId}` : undefined
                }
              />
              <button type="submit" disabled={disabled}>
                Agregar
              </button>
            </div>
            {form.inputError && (
              <p
                id={`forbidden-error-${serverId}`}
                role="alert"
                className="forbidden-words-error"
              >
                {form.inputError}
              </p>
            )}
          </form>
          <p aria-live="polite">
            {form.draft.length} / 500 palabras
            {form.dirty ? ' · Cambios sin guardar' : ''}
          </p>
          {form.draft.length === 0 ? (
            <p>
              La lista está vacía
              {form.dirty
                ? '. Guardá para desactivar el filtro.'
                : '; el filtro está desactivado.'}
            </p>
          ) : (
            <ul className="forbidden-words-list">
              {form.draft.map((item) => (
                <li key={item}>
                  <span>{item}</span>
                  <button
                    type="button"
                    disabled={disabled}
                    aria-label={`Quitar ${item}`}
                    onClick={() => form.removeWord(item)}
                  >
                    Quitar
                  </button>
                </li>
              ))}
            </ul>
          )}
          {form.requiresReview && (
            <div className="forbidden-words-recovery">
              <h5>Revisá los cambios</h5>
              <p>
                {form.uncertain
                  ? 'No pudimos confirmar el guardado.'
                  : 'La lista cambió en otra sesión.'}{' '}
                Compará tu borrador con la lista vigente antes de continuar.
              </p>
              {form.current ? (
                <>
                  <div className="forbidden-words-comparison">
                    <div>
                      <strong>Tu borrador</strong>
                      <WordList words={form.draft} />
                    </div>
                    <div>
                      <strong>Lista vigente</strong>
                      <WordList words={form.current.words} />
                    </div>
                  </div>
                  <p>Guardar tu lista reemplazará la lista vigente.</p>
                  <div className="forbidden-words-actions">
                    <button
                      type="button"
                      disabled={form.loading || form.pending}
                      onClick={form.useCurrent}
                    >
                      Usar lista vigente
                    </button>
                    <button
                      type="button"
                      disabled={form.loading || form.pending}
                      onClick={() => void form.saveDraftOverCurrent()}
                    >
                      Guardar mi lista sobre la vigente
                    </button>
                  </div>
                </>
              ) : (
                <button
                  type="button"
                  disabled={form.loading || form.pending}
                  onClick={() => void form.refresh()}
                >
                  Consultar lista vigente
                </button>
              )}
            </div>
          )}
          <div className="forbidden-words-actions">
            {Boolean(form.error) && (
              <button
                type="button"
                disabled={form.loading || form.pending}
                onClick={() => void form.refresh()}
              >
                Reintentar lista
              </button>
            )}
            <button
              className="servers-primary"
              type="button"
              disabled={form.saveDisabled}
              onClick={() => void form.save()}
            >
              {form.pending ? 'Guardando…' : 'Guardar cambios'}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
function WordList({ words }: { words: readonly string[] }) {
  return words.length ? (
    <ul>
      {words.map((word) => (
        <li key={word}>{word}</li>
      ))}
    </ul>
  ) : (
    <p>Lista vacía</p>
  );
}
