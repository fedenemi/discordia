import { useState, type ReactNode } from 'react';
import './management.css';

export type ManagementSection =
  | 'notifications'
  | 'metrics'
  | 'general'
  | 'channels'
  | 'roles'
  | 'members'
  | 'invitations'
  | 'moderation'
  | 'emojis'
  | 'deletion';
const sections = [
  {
    id: 'notifications',
    label: 'Notificaciones',
    hint: 'Tus avisos y silencios',
    description:
      'Elegí qué avisos querés recibir. Estos cambios solo afectan a tu cuenta.',
  },
  {
    id: 'metrics',
    label: 'Métricas',
    hint: 'Actividad de la comunidad',
    description:
      'Conocé cómo participa tu comunidad durante el período seleccionado.',
  },
  {
    id: 'general',
    label: 'General',
    hint: 'Nombre e imágenes',
    description: 'Actualizá el nombre, el ícono y el banner del servidor.',
  },
  {
    id: 'channels',
    label: 'Canales',
    hint: 'Secciones y canales',
    description: 'Creá secciones y arrastrá los canales para organizarlos.',
  },
  {
    id: 'roles',
    label: 'Roles y permisos',
    hint: 'Acceso y rol inicial',
    description:
      'Definí qué puede hacer cada rol y cuál reciben los nuevos miembros.',
  },
  {
    id: 'members',
    label: 'Miembros',
    hint: 'Personas y roles asignados',
    description:
      'Encontrá a las personas de tu comunidad y administrá sus roles.',
  },
  {
    id: 'invitations',
    label: 'Invitaciones',
    hint: 'Enlaces de acceso',
    description:
      'Invitá a nuevas personas y controlá los enlaces que siguen activos.',
  },
  {
    id: 'moderation',
    label: 'Moderación',
    hint: 'Silenciamientos y baneos',
    description:
      'Cuidá las conversaciones y revisá las restricciones de la comunidad.',
  },
  {
    id: 'emojis',
    label: 'Emojis',
    hint: 'Emojis personalizados',
    description:
      'Subí y eliminá los emojis que tu comunidad usa en mensajes y reacciones.',
  },
  {
    id: 'deletion',
    label: 'Eliminar servidor',
    hint: 'Acción permanente del propietario',
    description: 'Revisá las consecuencias antes de confirmar la eliminación.',
  },
] as const;

const navigationGroups = [
  { label: 'Configuración', ids: ['general', 'notifications'] },
  { label: 'Estructura del servidor', ids: ['channels', 'roles'] },
  {
    label: 'Comunidad',
    ids: ['members', 'invitations', 'moderation', 'emojis', 'metrics'],
  },
  { label: 'Zona de peligro', ids: ['deletion'] },
] as const;

type Props = Record<
  Exclude<
    ManagementSection,
    'general' | 'deletion' | 'metrics' | 'emojis' | 'notifications'
  >,
  ReactNode
> & {
  notifications?: ReactNode;
  general?: ReactNode;
  emojis?: ReactNode;
  metrics?: ReactNode;
  canViewMetrics?: boolean;
  deletion?: ReactNode;
  ownershipTransfer?: ReactNode;
  canManageSettings?: boolean;
  serverName?: string;
  active?: ManagementSection;
  select: (section?: ManagementSection) => void;
};

/** Hide inactive presentation without retiring the existing hook owners.
 * Sections mount on first use and stay mounted when switching or closing, so
 * role drafts, captured deletion targets and uncertain operations are retained.
 */
export function ServerManagement(props: Props) {
  const { active, select } = props;
  const [visited, setVisited] = useState<ReadonlySet<ManagementSection>>(
    () => new Set(),
  );
  if (active && !visited.has(active)) setVisited(new Set([...visited, active]));
  return (
    <section
      className="management-workspace"
      hidden={!active}
      aria-label="Administración del servidor"
    >
      <ManagementHeading serverName={props.serverName} select={select} />
      <div className="management-layout">
        <ManagementNavigation
          active={active}
          select={select}
          canManageSettings={props.canManageSettings}
          canViewMetrics={props.canViewMetrics}
          ownershipTransfer={props.ownershipTransfer}
        />
        <div className="management-panels">
          {sections
            .filter(
              ({ id }) =>
                visited.has(id) && (id !== 'metrics' || props.canViewMetrics),
            )
            .map((section) => (
              <ManagementContent
                key={section.id}
                section={section}
                active={active}
              >
                {props[section.id]}
              </ManagementContent>
            ))}
        </div>
      </div>
    </section>
  );
}

function ManagementHeading({
  serverName,
  select,
}: Pick<Props, 'serverName' | 'select'>) {
  return (
    <header className="management-heading">
      <div>
        <p className="servers-eyebrow">TU COMUNIDAD</p>
        <h2>Administrar servidor</h2>
        <p className="management-server-name">{serverName}</p>
      </div>
      <button
        type="button"
        className="management-back"
        onClick={() => select()}
      >
        <span aria-hidden="true">←</span> Volver a los canales
      </button>
    </header>
  );
}

function ManagementContent({
  section,
  active,
  children,
}: {
  section: (typeof sections)[number];
  active?: ManagementSection;
  children: ReactNode;
}) {
  return (
    <div
      className="management-content"
      hidden={active !== section.id}
      aria-label={section.label}
    >
      <header className="management-section-heading">
        <span className="management-section-icon" aria-hidden="true">
          <ManagementIcon section={section.id} />
        </span>
        <div>
          <h3>{section.label}</h3>
          <p>{section.description}</p>
        </div>
      </header>
      {children}
    </div>
  );
}

function ManagementNavigation({
  active,
  select,
  canManageSettings,
  canViewMetrics,
  ownershipTransfer,
}: Pick<
  Props,
  | 'active'
  | 'select'
  | 'canManageSettings'
  | 'canViewMetrics'
  | 'ownershipTransfer'
>) {
  return (
    <nav
      className="management-navigation"
      aria-label="Secciones de administración"
    >
      {navigationGroups.map((group) => (
        <div className="management-navigation-group" key={group.label}>
          <p>{group.label}</p>
          {group.ids[0] === 'deletion' && ownershipTransfer}
          {group.ids
            .filter(
              (id) =>
                (id !== 'general' || canManageSettings) &&
                (id !== 'metrics' || canViewMetrics),
            )
            .map((id) => {
              const section = sections.find((item) => item.id === id)!;
              return (
                <button
                  type="button"
                  key={id}
                  aria-label={section.label}
                  aria-current={active === id ? 'page' : undefined}
                  onClick={() => select(id)}
                >
                  <ManagementIcon section={id} />
                  <span>
                    <strong>{section.label}</strong>
                    <small>{section.hint}</small>
                  </span>
                  <span
                    className="management-navigation-arrow"
                    aria-hidden="true"
                  >
                    ›
                  </span>
                </button>
              );
            })}
        </div>
      ))}
    </nav>
  );
}

function ManagementIcon({ section }: { section: ManagementSection }) {
  const paths: Record<ManagementSection, string> = {
    notifications: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4',
    metrics: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
    general:
      'M12 3v3M12 18v3M3 12h3M18 12h3M6 6l2 2M16 16l2 2M6 18l2-2M16 8l2-2M16 12a4 4 0 1 0-8 0 4 4 0 0 0 8 0Z',
    deletion: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',
    channels: 'M9 3 7 21M17 3l-2 18M4 8h17M3 16h17',
    roles: 'M12 3 4 6v6c0 4 4 7 8 9 4-2 8-5 8-9V6l-8-3ZM9 12l2 2 4-4',
    members:
      'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM17 4a4 4 0 0 1 0 8M22 21v-2a4 4 0 0 0-3-3.87',
    invitations:
      'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
    moderation: 'M12 3 4 6v6c0 4 4 7 8 9 4-2 8-5 8-9V6l-8-3ZM12 8v5M12 16v.01',
    emojis:
      'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01',
  };
  return (
    <svg
      viewBox="0 0 24 24"
      width="22"
      height="22"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={paths[section]} />
    </svg>
  );
}

export function ManagementCard({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section className="management-card">
      <header className="management-card-heading">
        <h4>{title}</h4>
        <p>{description}</p>
      </header>
      <div className="management-card-body">{children}</div>
    </section>
  );
}
