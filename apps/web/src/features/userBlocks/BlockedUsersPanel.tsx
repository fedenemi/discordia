import { useRef, useState, type RefObject } from 'react';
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

type BlockList = ReturnType<typeof useUserBlockList>;
type BlockNames = ReturnType<typeof useUserBlockNames>;
type SelectBlock = (
  target: UserBlockTarget,
  trigger: HTMLButtonElement,
) => void;

function BlockedUsersHeading({
  list,
  heading,
}: {
  list: BlockList;
  heading: RefObject<HTMLHeadingElement | null>;
}) {
  return (
    <div className="profile-blocks-heading">
      <div>
        <h2 id="profile-blocks-title" ref={heading} tabIndex={-1}>
          Usuarios bloqueados
        </h2>
        <p>Administrá quién puede iniciar contacto privado con vos.</p>
      </div>
      {Boolean(list.error) && (
        <button
          type="button"
          className="secondary-button"
          disabled={list.loading || list.loadingMore}
          onClick={() => void list.refresh()}
        >
          Reintentar
        </button>
      )}
    </div>
  );
}

function BlockedUsersFeedback({
  list,
  profiles,
}: {
  list: BlockList;
  profiles: BlockNames;
}) {
  return (
    <>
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
    </>
  );
}

function BlockedUserRow({
  userId,
  blockedAt,
  name,
  select,
}: {
  userId: string;
  blockedAt: string;
  name: string;
  select: SelectBlock;
}) {
  return (
    <li>
      <div>
        <strong>{name}</strong>
        <span>Bloqueado el {blockedDate(blockedAt)}</span>
        <code>{userId}</code>
      </div>
      <button
        type="button"
        className="secondary-button"
        onClick={(event) => select({ userId, name }, event.currentTarget)}
      >
        Desbloquear
      </button>
    </li>
  );
}

function BlockedUsersList({
  list,
  names,
  select,
}: {
  list: BlockList;
  names: BlockNames['names'];
  select: SelectBlock;
}) {
  return (
    <>
      {list.blocks.length > 0 && (
        <ul className="profile-blocks-list">
          {list.blocks.map((block) => (
            <BlockedUserRow
              key={block.userId}
              {...block}
              name={names.get(block.userId) ?? 'Usuario'}
              select={select}
            />
          ))}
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
    </>
  );
}

export function BlockedUsersPanel({
  namesReader,
}: {
  namesReader?: ProfileNamesReader;
}) {
  const list = useUserBlockList();
  const profiles = useUserBlockNames(list.blocks, namesReader);
  const [selected, setSelected] = useState<UserBlockTarget | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const confirmed = useRef(false);
  const select: SelectBlock = (target, button) => {
    trigger.current = button;
    confirmed.current = false;
    setSelected(target);
  };
  return (
    <section className="profile-blocks" aria-labelledby="profile-blocks-title">
      <BlockedUsersHeading list={list} heading={heading} />
      <BlockedUsersFeedback list={list} profiles={profiles} />
      <BlockedUsersList list={list} names={profiles.names} select={select} />
      {selected && (
        <UserBlockDialog
          target={selected}
          close={() => setSelected(null)}
          changed={() => {
            confirmed.current = true;
          }}
          restoreFocus={() => {
            // The authoritative reread removes the old row even before its
            // replacement list arrives; the heading survives that refresh.
            if (confirmed.current) heading.current?.focus();
            else if (trigger.current?.isConnected) trigger.current.focus();
          }}
        />
      )}
    </section>
  );
}
