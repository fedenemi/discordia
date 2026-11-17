import { useState } from 'react';
import { IncidentForm } from './IncidentForm';
import { publishIncident, resolveIncident } from './api';
import type { PlatformIncident, PlatformSnapshot } from './contract';
import { useIncidentCommands, useStatusPage } from './useStatusPage';
import './status.css';

export function PlatformStatus() {
  const page = useStatusPage();
  const [target, setTarget] = useState<PlatformIncident | null>(null);
  const commands = useIncidentCommands(() => {
    setTarget(null);
    page.refresh();
  }, page.reload);
  return (
    <div className="platform-status">
      <p>
        Notices describe staff-declared incidents. They do not automatically measure
        service health.
      </p>
      {commands.feedback && <p role="status">{commands.feedback}</p>}
      {commands.error && <p role="alert">{commands.error}</p>}
      {page.catalog.length > 0 && (
        <IncidentForm
          services={page.catalog}
          busy={commands.busy || !!target}
          submit={command => commands.mutate(signal => publishIncident(command, signal))}
        />
      )}
      <StatusResults page={page} busy={commands.busy || !!target} select={setTarget} />
      {target && (
        <ResolutionReview
          target={target}
          busy={commands.busy}
          cancel={() => setTarget(null)}
          confirm={() => void commands.mutate(signal => resolveIncident(target, signal))}
        />
      )}
    </div>
  );
}

function StatusResults({
  page,
  busy,
  select,
}: {
  page: ReturnType<typeof useStatusPage>;
  busy: boolean;
  select: (incident: PlatformIncident) => void;
}) {
  if (page.readError)
    return (
      <div role="alert">
        <p>{page.readError}</p>
        <button className="secondary-button" disabled={busy} onClick={page.reload}>
          Retry
        </button>
      </div>
    );
  const snapshot = page.snapshot;
  if (!snapshot) return <p role="status">Loading status…</p>;
  return (
    <>
      <h2>Current status: {snapshot.status}</h2>
      <p>{snapshot.active_count} active incidents</p>
      <section aria-label="Active incidents">
        {!snapshot.incidents.length && <p>No active incidents on this page.</p>}
        {snapshot.incidents.map(incident => (
          <IncidentCard
            key={incident.id}
            incident={incident}
            snapshot={snapshot}
            busy={busy}
            select={select}
          />
        ))}
      </section>
      {page.cursor && (
        <button disabled={busy} onClick={page.refresh}>
          First page
        </button>
      )}
      {snapshot.next_cursor && (
        <button disabled={busy} onClick={() => page.setCursor(snapshot.next_cursor)}>
          Next page
        </button>
      )}
    </>
  );
}

function IncidentCard({
  incident,
  snapshot,
  busy,
  select,
}: {
  incident: PlatformIncident;
  snapshot: PlatformSnapshot;
  busy: boolean;
  select: (incident: PlatformIncident) => void;
}) {
  return (
    <article className="incident-card">
      <h3>{incident.title}</h3>
      <p>
        {incident.kind} ·{' '}
        {incident.services
          .map(id => snapshot.services.find(service => service.id === id)?.name)
          .join(', ')}
      </p>
      <p className="incident-description">{incident.description}</p>
      <time dateTime={incident.created_at}>
        {new Date(incident.created_at).toUTCString()}
      </time>
      <br />
      <button disabled={busy} onClick={() => select(incident)}>
        Resolve {incident.title}
      </button>
    </article>
  );
}

function ResolutionReview({
  target,
  busy,
  cancel,
  confirm,
}: {
  target: PlatformIncident;
  busy: boolean;
  cancel: () => void;
  confirm: () => void;
}) {
  return (
    <div className="incident-card" role="group" aria-label="Confirm resolution">
      <h3>Resolve “{target.title}”?</h3>
      <p>
        The notice disappears after clients successfully refresh. Repeating resolution is
        safe.
      </p>
      <button disabled={busy} onClick={confirm}>
        Confirm resolution
      </button>{' '}
      <button disabled={busy} onClick={cancel}>
        Cancel
      </button>
    </div>
  );
}
