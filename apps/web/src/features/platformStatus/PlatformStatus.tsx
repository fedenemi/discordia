import { useEffect, useState } from 'react';
import {
  usePlatformStatus,
  type PlatformStatusReader,
} from '@discordia/shared';
import { useWorkspaceDialog } from '../../components/ui/useWorkspaceDialog';
import './platform-status.css';

const labels = {
  operational: 'Operativa',
  degraded: 'Degradada',
  maintenance: 'En mantenimiento',
};

export function WebPlatformStatus({
  reader,
}: {
  reader: PlatformStatusReader;
}) {
  const [visible, setVisible] = useState(
    document.visibilityState === 'visible',
  );
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  const model = usePlatformStatus(reader, visible);
  return model.authenticated ? (
    <StatusView key={model.sessionKey} model={model} />
  ) : null;
}

function StatusView({
  model,
}: {
  model: ReturnType<typeof usePlatformStatus>;
}) {
  const [open, setOpen] = useState(false);
  const modal = useWorkspaceDialog(open);
  const snapshot = model.snapshot;
  const label = model.failed
    ? 'Estado no disponible'
    : model.stale && snapshot
      ? 'Actualizando estado…'
      : snapshot
        ? labels[snapshot.status]
        : 'Consultando estado…';
  return (
    <>
      <StatusBanner model={model} label={label} open={() => setOpen(true)} />
      <dialog
        ref={modal.dialog}
        className="workspace-dialog platform-status-dialog"
        data-state={open ? 'open' : 'closed'}
        aria-labelledby="platform-status-heading"
        onCancel={(event) => {
          event.preventDefault();
          setOpen(false);
        }}
      >
        <div className="platform-status-content">
          <h2 ref={modal.heading} tabIndex={-1} id="platform-status-heading">
            Estado de la plataforma
          </h2>
          <button type="button" onClick={() => setOpen(false)}>
            Cerrar
          </button>
          <StatusDetails model={model} label={label} />
        </div>
      </dialog>
    </>
  );
}

function StatusDetails({
  model,
  label,
}: {
  model: ReturnType<typeof usePlatformStatus>;
  label: string;
}) {
  const { snapshot } = model;
  return (
    <>
      <p role="status">{label}</p>
      {model.stale && snapshot && (
        <p>Último estado conocido. No pudimos confirmar cambios.</p>
      )}
      <p>
        Los avisos los publica el equipo. Sin incidentes declarados no significa
        que todos los servicios estén disponibles.
      </p>
      {snapshot && <p>{snapshot.active_count} incidentes activos</p>}
      <IncidentDetails snapshot={snapshot} />
      {snapshot && !snapshot.incidents.length && (
        <p>No hay incidentes en esta página.</p>
      )}
      <div className="platform-status-actions">
        {model.failed && <button onClick={model.refresh}>Reintentar</button>}
        {model.cursor && <button onClick={model.first}>Primera página</button>}
        {snapshot?.next_cursor && (
          <button onClick={model.next}>Siguiente página</button>
        )}
      </div>
    </>
  );
}

function StatusBanner({
  model,
  label,
  open,
}: {
  model: ReturnType<typeof usePlatformStatus>;
  label: string;
  open: () => void;
}) {
  const { snapshot } = model;
  return (
    <aside
      className="platform-status-banner"
      aria-label="Estado de la plataforma"
      data-incident={!!snapshot?.active_count}
    >
      <span role="status">
        {label}
        {snapshot?.active_count ? ` · ${snapshot.active_count} incidentes` : ''}
      </span>
      <button type="button" onClick={open}>
        Ver estado
      </button>
    </aside>
  );
}

function IncidentDetails({
  snapshot,
}: {
  snapshot: ReturnType<typeof usePlatformStatus>['snapshot'];
}) {
  return (
    <>
      {snapshot?.incidents.map((incident) => (
        <article key={incident.id}>
          <h3>{incident.title}</h3>
          <p>
            {labels[incident.kind]} ·{' '}
            {incident.services
              .map(
                (id) =>
                  snapshot.services.find((service) => service.id === id)?.name,
              )
              .join(', ')}
          </p>
          <p className="platform-incident-description">
            {incident.description}
          </p>
          <time dateTime={incident.created_at}>
            {new Date(incident.created_at).toLocaleString()}
          </time>
        </article>
      ))}
    </>
  );
}
