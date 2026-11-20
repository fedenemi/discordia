import {
  groupChannelPeople,
  usePresence,
  type ChannelPeople,
  type ChannelPerson,
} from '@discordia/shared';
import { motion } from 'motion/react';
import { useState } from 'react';

import { riseIn, stagger } from '../../design/motion';
import { Avatar, Button, Skeleton } from '../../design/primitives';
import { presenceToneFor, usePeople } from '../social/people';

const STORAGE_KEY = 'discordia.peoplePanel';
/** Presence is observed for a window of people, not for an unbounded list. */
const PRESENCE_WINDOW = 100;

function readOpen(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'open';
  } catch {
    // Storage can be blocked; the panel then simply starts closed.
    return false;
  }
}

/**
 * Whether the people panel is wanted. The choice is a per-browser convenience,
 * so it lives in local storage and the panel works without it.
 */
export function usePeoplePanelPreference() {
  const [open, setOpen] = useState(readOpen);
  function choose(next: boolean) {
    setOpen(next);
    try {
      localStorage.setItem(STORAGE_KEY, next ? 'open' : 'closed');
    } catch {
      // Not remembered for next time; nothing else depends on it.
    }
  }
  return [open, choose] as const;
}

function Loading() {
  return (
    <ul className="people__list" aria-hidden="true">
      {[70, 55, 80, 60, 45].map((width) => (
        <li key={width} className="people__row">
          <Skeleton width={24} height={24} />
          <Skeleton width={`${width}%`} />
        </li>
      ))}
    </ul>
  );
}

type RowProps = {
  person: ChannelPerson;
  tone: ReturnType<typeof presenceToneFor>;
};

function Row({ person, tone }: RowProps) {
  const { openProfile } = usePeople();
  return (
    <motion.li variants={riseIn} layout="position">
      <button
        type="button"
        className="people__row"
        // The avatar's initials would otherwise be read before the name.
        aria-label={person.name}
        onClick={() => openProfile(person.userId)}
      >
        <Avatar
          name={person.name}
          src={person.avatarUrl}
          size={24}
          presence={tone}
        />
        <span className="people__name">{person.name}</span>
      </button>
    </motion.li>
  );
}

function Groups({ people }: { people: readonly ChannelPerson[] }) {
  const ids = people.slice(0, PRESENCE_WINDOW).map((person) => person.userId);
  const { statuses } = usePresence(ids);
  const groups = groupChannelPeople(people, statuses);
  // With no presence at all the single "unknown" group needs no heading.
  const headings = groups.some((group) => group.key !== 'unknown');
  return (
    <>
      {groups.map((group) => (
        <section key={group.key} aria-label={group.title}>
          {headings ? (
            <h3 className="people__heading">
              {group.title} — {group.people.length}
            </h3>
          ) : null}
          <motion.ul
            className="people__list"
            variants={stagger}
            initial="hidden"
            animate="visible"
          >
            {group.people.map((person) => (
              <Row
                key={person.userId}
                person={person}
                tone={presenceToneFor(
                  statuses.get(person.userId.toLowerCase()),
                )}
              />
            ))}
          </motion.ul>
        </section>
      ))}
    </>
  );
}

function Body({ model }: { model: ChannelPeople }) {
  if (model.status === 'loading') return <Loading />;
  if (model.status === 'error') {
    return (
      <p className="search__notice" role="alert">
        No pudimos cargar las personas del canal.{' '}
        <button type="button" className="auth__link" onClick={model.retry}>
          Reintentar
        </button>
      </p>
    );
  }
  if (model.people.length === 0) {
    return <p className="search__notice">No hay personas para mostrar.</p>;
  }
  return (
    <>
      <Groups people={model.people} />
      {model.hasMore ? (
        <Button
          variant="ghost"
          busy={model.loadingMore}
          onClick={() => void model.loadMore()}
        >
          Ver más personas
        </Button>
      ) : null}
    </>
  );
}

/**
 * Who can see the selected channel. The list comes from the mention selector,
 * the only people listing an ordinary member may read, so it is deliberately
 * not presented as a server roster: there are no roles, no member counts for
 * the server and no moderation actions here, and the caption says what the
 * list is. Choosing a person opens the same profile card as a message author.
 */
export function PeoplePanel({ model }: { model: ChannelPeople }) {
  return (
    <div className="people">
      <h2 className="people__title">Personas del canal</h2>
      <p className="people__caption">Quienes pueden ver este canal.</p>
      <Body model={model} />
    </div>
  );
}
