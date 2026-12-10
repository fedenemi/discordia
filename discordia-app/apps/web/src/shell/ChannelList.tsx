import { AnimatePresence, motion } from 'motion/react';
import {
  useState,
  type DragEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';

import { Icon } from '../design/icons';
import { riseIn, spring } from '../design/motion';
import type { MenuAnchor } from '../design/overlays';
import { MentionBadge, Skeleton } from '../design/primitives';

export type ListChannel = {
  id: string;
  name: string;
  kind: 'text' | 'voice';
  unread?: boolean;
  mentioned?: boolean;
  muted?: boolean;
  /** Who is in a voice channel right now. */
  /** `pending` while the name is still being looked up. */
  participants?: readonly { id: string; name: string; pending?: boolean }[];
};

export type ListCategory = {
  /** `null` is the server's uncategorised "General" group. */
  id: string | null;
  name: string;
  channels: readonly ListChannel[];
};

export type ChannelListActions = {
  selected?: string;
  onSelect: (channelId: string) => void;
  onChannelMenu?: (channel: ListChannel, anchor: MenuAnchor) => void;
  onCategoryMenu?: (category: ListCategory, anchor: MenuAnchor) => void;
  onCategoryAdd?: (categoryId: string | null) => void;
  /** Drop of a channel at `index` of a category; omit to disable dragging. */
  onMoveChannel?: (
    channelId: string,
    categoryId: string | null,
    index: number,
  ) => void;
};

const DRAG_TYPE = 'application/x-discordia-channel';

function pointer(event: MouseEvent): MenuAnchor {
  return { x: event.clientX, y: event.clientY };
}

/** Drop-target wiring shared by rows and category headers. */
function useDropTarget(onDrop?: (channelId: string) => void) {
  const [over, setOver] = useState(false);
  if (!onDrop) return { over: false, handlers: {} };
  const accepts = (event: DragEvent) =>
    event.dataTransfer.types.includes(DRAG_TYPE);
  return {
    over,
    handlers: {
      onDragOver: (event: DragEvent) => {
        if (!accepts(event)) return;
        event.preventDefault();
        setOver(true);
      },
      onDragLeave: () => setOver(false),
      onDrop: (event: DragEvent) => {
        setOver(false);
        const id = event.dataTransfer.getData(DRAG_TYPE);
        if (id) onDrop(id);
      },
    },
  };
}

/** The people inside a voice channel, listed under its row. */
function Voices({ people }: { people: ListChannel['participants'] }) {
  if (!people?.length) return null;
  return (
    <ul className="channel-row__voices" aria-label="En el canal">
      {people.map((person) => (
        <li key={person.id}>
          <Icon name="mic" size={12} />
          {person.pending ? (
            <>
              <Skeleton width={72} height={10} />
              <span className="visually-hidden">Cargando nombre…</span>
            </>
          ) : (
            person.name
          )}
        </li>
      ))}
    </ul>
  );
}

type RowProps = ChannelListActions & {
  channel: ListChannel;
  categoryId: string | null;
  index: number;
};

/**
 * One compact channel row. The highlight is a shared-layout element: changing
 * channel slides the same highlight to the new row. Dropping another channel
 * on a row places it just above.
 */
function ChannelRow({ channel, categoryId, index, ...actions }: RowProps) {
  const current = actions.selected === channel.id;
  const move = actions.onMoveChannel;
  const drop = useDropTarget(
    move ? (id) => move(id, categoryId, index) : undefined,
  );
  const state = [
    current ? 'is-selected' : '',
    channel.unread ? 'is-unread' : '',
    channel.muted ? 'is-muted' : '',
    drop.over ? 'is-drop-target' : '',
  ].join(' ');
  return (
    <motion.li variants={riseIn} initial="hidden" animate="visible" layout>
      <button
        type="button"
        className={`channel-row ${state}`}
        aria-current={current ? 'page' : undefined}
        draggable={Boolean(move)}
        onDragStart={(event) => {
          event.dataTransfer.setData(DRAG_TYPE, channel.id);
          event.dataTransfer.effectAllowed = 'move';
        }}
        {...drop.handlers}
        onClick={() => actions.onSelect(channel.id)}
        onContextMenu={(event) => {
          if (!actions.onChannelMenu) return;
          event.preventDefault();
          actions.onChannelMenu(channel, pointer(event));
        }}
      >
        {current ? (
          <motion.span
            layoutId="channel-highlight"
            className="channel-row__highlight"
            transition={spring('snappy')}
          />
        ) : null}
        <span className="channel-row__icon">
          <Icon name={channel.kind === 'voice' ? 'volume' : 'hash'} size={16} />
        </span>
        <span className="channel-row__name">{channel.name}</span>
        {channel.muted ? <Icon name="bellOff" size={13} /> : null}
        <MentionBadge active={channel.mentioned} label="Te mencionaron" />
      </button>
      <Voices people={channel.participants} />
    </motion.li>
  );
}

type CategoryProps = ChannelListActions & { category: ListCategory };

function CategoryHeader({
  category,
  open,
  onToggle,
  ...actions
}: CategoryProps & { open: boolean; onToggle: () => void }) {
  const move = actions.onMoveChannel;
  // Dropping on the header appends to the end of that group.
  const drop = useDropTarget(
    move ? (id) => move(id, category.id, category.channels.length) : undefined,
  );
  return (
    <div
      className={`channel-group__bar ${drop.over ? 'is-drop-target' : ''}`}
      {...drop.handlers}
      onContextMenu={(event) => {
        if (!actions.onCategoryMenu) return;
        event.preventDefault();
        actions.onCategoryMenu(category, pointer(event));
      }}
    >
      <button
        type="button"
        className="channel-group__header"
        aria-expanded={open}
        onClick={onToggle}
      >
        <motion.span
          className="channel-group__chevron"
          animate={{ rotate: open ? 0 : -90 }}
          transition={spring('snappy')}
        >
          <Icon name="chevron" size={12} />
        </motion.span>
        {category.name}
      </button>
      {actions.onCategoryAdd ? (
        <button
          type="button"
          className="channel-group__add"
          aria-label={`Crear canal en ${category.name}`}
          onClick={() => actions.onCategoryAdd?.(category.id)}
        >
          <Icon name="plus" size={14} />
        </button>
      ) : null}
    </div>
  );
}

function Category({ category, ...actions }: CategoryProps) {
  const [open, setOpen] = useState(true);
  return (
    <section className="channel-group">
      <CategoryHeader
        category={category}
        open={open}
        onToggle={() => setOpen((current) => !current)}
        {...actions}
      />
      <AnimatePresence initial={false}>
        {open ? (
          <motion.ul
            className="channel-group__list"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={spring('smooth')}
          >
            {category.channels.map((channel, index) => (
              <ChannelRow
                key={channel.id}
                channel={channel}
                categoryId={category.id}
                index={index}
                {...actions}
              />
            ))}
          </motion.ul>
        ) : null}
      </AnimatePresence>
    </section>
  );
}

type ChannelListProps = ChannelListActions & {
  title: string;
  categories: readonly ListCategory[];
  /** Opens the server menu from the title; omit for a plain heading. */
  onTitleMenu?: (anchor: MenuAnchor) => void;
  /** Replaces the list: loading skeletons, an error, an empty explanation. */
  status?: ReactNode;
};

/** Collapsible categories of compact channel rows under the server title. */
export function ChannelList({
  title,
  categories,
  onTitleMenu,
  status,
  ...actions
}: ChannelListProps) {
  return (
    <div className="channel-list">
      {onTitleMenu ? (
        <button
          type="button"
          className="channel-list__title channel-list__title--menu"
          aria-haspopup="menu"
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            onTitleMenu({ x: box.left + 8, y: box.bottom + 4 });
          }}
        >
          <span>{title}</span>
          <Icon name="chevron" size={14} />
        </button>
      ) : (
        <h2 className="channel-list__title">{title}</h2>
      )}
      {status ??
        (categories.length === 0 ? (
          <p className="channel-list__empty">No hay canales disponibles.</p>
        ) : (
          categories.map((category) => (
            <Category
              key={category.id ?? 'general'}
              category={category}
              {...actions}
            />
          ))
        ))}
    </div>
  );
}
