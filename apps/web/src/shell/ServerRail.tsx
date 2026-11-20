import { motion } from 'motion/react';

import { Icon } from '../design/icons';
import { spring } from '../design/motion';
import type { MenuAnchor } from '../design/overlays';
import { MentionBadge, Tooltip } from '../design/primitives';

export type RailServer = {
  id: string;
  name: string;
  iconUrl?: string | null;
  unread?: boolean;
  mentioned?: boolean;
};

type ServerRailProps = {
  servers: readonly RailServer[];
  /** `'home'` selects direct messages; otherwise a server id. */
  selected: string;
  onSelect: (id: string) => void;
  /** Opens the add menu (create or join) next to the plus entry. */
  onAdd?: (anchor: MenuAnchor) => void;
  onServerMenu?: (server: RailServer, anchor: MenuAnchor) => void;
  /** Shown under the list while more pages exist. */
  onLoadMore?: () => void;
};

function serverInitials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => [...word][0] ?? '')
    .join('')
    .toLocaleUpperCase('es-AR');
}

/**
 * One rail entry. The selection pill is a shared-layout element, so moving the
 * selection slides one pill between entries instead of fading two.
 */
function RailItem({
  label,
  selected,
  unread = false,
  mentioned = false,
  onClick,
  onContextMenu,
  children,
}: {
  label: string;
  selected: boolean;
  unread?: boolean;
  mentioned?: boolean;
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onContextMenu?: (event: React.MouseEvent) => void;
  children: React.ReactNode;
}) {
  return (
    <li className="rail-item">
      {selected ? (
        <motion.span
          layoutId="rail-pill"
          className="rail-item__pill rail-item__pill--selected"
          transition={spring('snappy')}
        />
      ) : unread ? (
        <span className="rail-item__pill" />
      ) : null}
      <Tooltip label={label} side="right">
        <motion.button
          type="button"
          className={`rail-item__button ${selected ? 'is-selected' : ''}`}
          aria-label={label}
          aria-current={selected ? 'page' : undefined}
          onClick={onClick}
          onContextMenu={onContextMenu}
          whileHover={{ scale: 1.06 }}
          whileTap={{ scale: 0.92 }}
          transition={spring('bouncy')}
        >
          {children}
        </motion.button>
      </Tooltip>
      <span className="rail-item__badge">
        <MentionBadge active={mentioned} label="Te mencionaron" />
      </span>
    </li>
  );
}

/** Vertical list of servers with the home entry on top and "create" at the end. */
export function ServerRail({
  servers,
  selected,
  onSelect,
  onAdd,
  onServerMenu,
  onLoadMore,
}: ServerRailProps) {
  return (
    <ul className="rail">
      <RailItem
        label="Mensajes directos"
        selected={selected === 'home'}
        onClick={() => onSelect('home')}
      >
        <span className="rail-item__glyph rail-item__glyph--home">
          <Icon name="message" size={20} />
        </span>
      </RailItem>
      <li className="rail__divider" aria-hidden="true" />
      {servers.map((server) => (
        <RailItem
          key={server.id}
          label={server.name}
          selected={selected === server.id}
          unread={server.unread}
          mentioned={server.mentioned}
          onClick={() => onSelect(server.id)}
          onContextMenu={(event) => {
            if (!onServerMenu) return;
            event.preventDefault();
            onServerMenu(server, { x: event.clientX, y: event.clientY });
          }}
        >
          {server.iconUrl ? (
            <img src={server.iconUrl} alt="" />
          ) : (
            <span className="rail-item__glyph">
              {serverInitials(server.name)}
            </span>
          )}
        </RailItem>
      ))}
      {onLoadMore ? (
        <RailItem
          label="Cargar más servidores"
          selected={false}
          onClick={onLoadMore}
        >
          <span className="rail-item__glyph">
            <Icon name="chevron" size={18} />
          </span>
        </RailItem>
      ) : null}
      {onAdd ? (
        <RailItem
          label="Agregar un servidor"
          selected={false}
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            onAdd({ x: box.right + 8, y: box.top });
          }}
        >
          <span className="rail-item__glyph rail-item__glyph--create">
            <Icon name="plus" size={20} />
          </span>
        </RailItem>
      ) : null}
    </ul>
  );
}
