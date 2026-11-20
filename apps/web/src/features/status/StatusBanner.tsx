import {
  usePlatformStatus,
  type PlatformIncident,
  type PlatformSnapshot,
  type PlatformStatusReader,
} from '@discordia/shared';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState, useSyncExternalStore } from 'react';

import { Icon } from '../../design/icons';
import { spring } from '../../design/motion';
import './status.css';

function subscribeToVisibility(notify: () => void) {
  document.addEventListener('visibilitychange', notify);
  return () => document.removeEventListener('visibilitychange', notify);
}

/** Polling only runs while the tab is visible. */
function usePageVisible(): boolean {
  return useSyncExternalStore(
    subscribeToVisibility,
    () => document.visibilityState === 'visible',
  );
}

const since = new Intl.DateTimeFormat('es-AR', {
  dateStyle: 'short',
  timeStyle: 'short',
});

function Incident({
  incident,
  names,
}: {
  incident: PlatformIncident;
  names: Map<string, string>;
}) {
  return (
    <li className="status__incident">
      <strong>{incident.title}</strong>
      <span className="status__meta">
        {incident.kind === 'maintenance' ? 'Mantenimiento' : 'Degradación'}
        {' · desde '}
        {since.format(new Date(incident.created_at))}
        {' · '}
        {incident.services.map((id) => names.get(id) ?? id).join(', ')}
      </span>
      <p>{incident.description}</p>
    </li>
  );
}

function summary(snapshot: PlatformSnapshot): string {
  const first = snapshot.incidents[0]?.title;
  const kind =
    snapshot.status === 'maintenance'
      ? 'Mantenimiento en curso'
      : 'Servicio degradado';
  const more = snapshot.active_count - 1;
  if (!first) return kind;
  return more > 0 ? `${kind}: ${first} (+${more} más)` : `${kind}: ${first}`;
}

/**
 * Staff-declared incidents, shown above the workspace while any is active. An
 * operational or unreadable status renders nothing: the banner never claims
 * that everything works, it only reports declared problems.
 */
export function StatusBanner({ reader }: { reader: PlatformStatusReader }) {
  const status = usePlatformStatus(reader, usePageVisible());
  const [open, setOpen] = useState(false);
  const snapshot = status.snapshot;
  const active = snapshot && snapshot.status !== 'operational';

  // A different login must not inherit an expanded panel.
  useEffect(() => setOpen(false), [status.sessionKey]);

  const names = new Map(snapshot?.services.map((s) => [s.id, s.name]));
  return (
    <AnimatePresence initial={false}>
      {active ? (
        <motion.section
          className={`status status--${snapshot.status}`}
          aria-label="Estado de la plataforma"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={spring('smooth')}
        >
          <button
            type="button"
            className="status__bar"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            <span className="status__dot" aria-hidden="true" />
            <span className="status__summary">{summary(snapshot)}</span>
            <Icon name="chevron" size={14} />
          </button>
          {open ? (
            <ul className="status__list">
              {snapshot.incidents.map((incident) => (
                <Incident key={incident.id} incident={incident} names={names} />
              ))}
            </ul>
          ) : null}
        </motion.section>
      ) : null}
    </AnimatePresence>
  );
}
