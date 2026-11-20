import type { ServerDetail } from '@discordia/shared';
import { motion } from 'motion/react';
import { useEffect, useState, type ComponentType } from 'react';

import { Icon } from '../../design/icons';
import { popIn } from '../../design/motion';
import { IconButton } from '../../design/primitives';
import type { AdminServices } from '../../platform/services';
import './admin.css';

/**
 * What every administration section receives. `admin` holds the adapters that
 * only administration uses; the rest come from `useServices()`.
 */
export type AdminSectionProps = {
  server: ServerDetail;
  admin: AdminServices;
  /** Reloads the server's navigation after a change that affects it. */
  onRefresh: () => void;
  /** Closes the settings (for example after the server is deleted or left). */
  onClose: () => void;
};

export type AdminSection = {
  id: string;
  label: string;
  /** Sections after a divider are destructive and drawn apart. */
  danger?: boolean;
  component: ComponentType<AdminSectionProps>;
};

type ServerSettingsProps = AdminSectionProps & {
  sections: readonly AdminSection[];
};

/**
 * Full-window server administration: a section list on the left and the
 * selected section on the right. Sections are registered by the caller, so each
 * one lives in its own file and mounts only while it is selected; the server
 * authorises every action itself, the list is not a permission check.
 */
export function ServerSettings({ sections, ...props }: ServerSettingsProps) {
  const [current, setCurrent] = useState(sections[0]?.id);
  const { onClose } = props;
  const section = sections.find((item) => item.id === current) ?? sections[0];

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (!section) return null;
  const Body = section.component;
  return (
    <motion.div
      className="admin"
      role="dialog"
      aria-modal="true"
      aria-label={`Configuración de ${props.server.name}`}
      variants={popIn}
      initial="hidden"
      animate="visible"
      exit="exit"
    >
      <nav className="admin__nav" aria-label="Secciones">
        <h2>{props.server.name}</h2>
        {sections.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`admin__tab ${item.danger ? 'is-danger' : ''}`}
            aria-current={item.id === section.id ? 'page' : undefined}
            onClick={() => setCurrent(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>
      <section className="admin__body" aria-label={section.label}>
        <header className="admin__header">
          <h1>{section.label}</h1>
          <IconButton label="Cerrar configuración" onClick={onClose}>
            <Icon name="close" />
          </IconButton>
        </header>
        <div className="admin__content">
          <Body key={section.id} {...props} />
        </div>
      </section>
    </motion.div>
  );
}
