import { useState } from 'react';
import {
  useUserBlockList,
  useUserBlockNames,
  type ProfileNamesReader,
} from '@discordia/shared';
import { UserBlockDialog, type UserBlockTarget } from './UserBlockDialog';
import './user-blocks.css';

function blockedDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Fecha no disponible'
    : new Intl.DateTimeFormat('es-AR', {
        dateStyle: 'medium',
        timeZone: 'UTC',
      }).format(date);
}

export function BlockedUsersPanel({
  namesReader,
}: {
  namesReader?: ProfileNamesReader;
}) {
  const list = useUserBlockList();
  const profiles = useUserBlockNames(list.blocks, namesReader);
  const [selected, setSelected] = useState<UserBlockTarget | null>(null);
  return (
    <section className="profile-blocks" aria-labelledby="profile-blocks-title">
      <div className="profile-blocks-heading">
        <div>
          <h2 id="profile-blocks-title">Usuarios bloqueados</h2>
          <p>Administrá quién puede iniciar contacto privado con vos.</p>
        </div>
        <button
          type="button"
          className="secondary-button"
          disabled={list.loading || list.loadingMore}
          onClick={() => void list.refresh()}
        >
          Actualizar
        </button>
      </div>
      {list.loading && !list.loaded && <p role="status">Cargando bloqueos…</p>}
      {list.error && (
        <div className="profile-blocks-error" role="alert">
          <p>{list.error}</p>
          <button type="button" onClick={() => void list.refresh()}>
            Reintentar
          </button>
        </div>
      )}
      {profiles.error && (
        <p className="profile-blocks-note" role="status">
          {profiles.error} Los identificadores siguen disponibles.
          <button type="button" onClick={profiles.retry}>
            Reintentar nombres
          </button>
        </p>
      )}
      {list.loaded && !list.error && list.blocks.length === 0 && (
        <p className="profile-blocks-empty">No bloqueaste a ningún usuario.</p>
      )}
      {list.blocks.length > 0 && (
        <ul className="profile-blocks-list">
          {list.blocks.map((block) => {
            const name = profiles.names.get(block.userId) ?? 'Usuario';
            return (
              <li key={block.userId}>
                <div>
                  <strong>{name}</strong>
                  <span>Bloqueado el {blockedDate(block.blockedAt)}</span>
                  <code>{block.userId}</code>
                </div>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => setSelected({ userId: block.userId, name })}
                >
                  Desbloquear
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {list.nextCursor && (
        <button
          type="button"
          className="secondary-button profile-blocks-more"
          disabled={list.loadingMore}
          onClick={() => void list.loadMore()}
        >
          {list.loadingMore ? 'Cargando…' : 'Cargar más'}
        </button>
      )}
      {selected && (
        <UserBlockDialog
          target={selected}
          close={() => setSelected(null)}
          changed={() => setSelected(null)}
        />
      )}
    </section>
  );
}
