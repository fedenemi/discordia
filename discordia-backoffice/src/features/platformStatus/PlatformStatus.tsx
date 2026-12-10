import { useState } from 'react';
import { IncidentForm } from './IncidentForm';
import { publishIncident, resolveIncident } from './api';
import type { PlatformIncident, PlatformSnapshot } from './contract';
import { useIncidentCommands, useStatusPage } from './useStatusPage';
import './status.css';

const timeFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

export function PlatformStatus() {
  const page = useStatusPage();
  const [target, setTarget] = useState<PlatformIncident | null>(null);
  const commands = useIncidentCommands(() => {
    setTarget(null);
    page.refresh();
  }, page.reload);
  const busy = commands.busy || !!target;
  const review: Review | null = target && {
    target,
    busy: commands.busy,
    cancel: () => setTarget(null),
    confirm: () => void commands.mutate(signal => resolveIncident(target, signal)),
  };
  // The review sits inside its incident card. If a live refresh or failed read
  // removes that card, show it on its own: every other control is disabled
  // while a resolution is under review, so Cancel must stay reachable.
  const reviewInline =
    !!target &&
    !page.readError &&
    !!page.snapshot?.incidents.some(incident => incident.id === target.id);
  return (
    <div className="platform-status">
      <p className="description">
        Notices describe staff-declared incidents. They do not automatically measure
        service health.
      </p>
      {commands.feedback && (
        <p role="status" className="status-feedback">
          {commands.feedback}
        </p>
      )}
      {commands.error && (
        <p role="alert" className="error-message">
          {commands.error}
        </p>
      )}
      <div className="status-layout">
        <div className="status-main">
          {review && !reviewInline && <ResolutionReview review={review} />}
          <StatusResults
            page={page}
            busy={busy}
            select={setTarget}
            review={reviewInline ? review : null}
          />
        </div>
        {page.catalog.length > 0 && (
          <aside className="status-aside">
            <IncidentForm
              services={page.catalog}
              busy={busy}
              submit={command =>
                commands.mutate(signal => publishIncident(command, signal))
              }
            />
          </aside>
        )}
      </div>
    </div>
  );
}

type Review = {
  target: PlatformIncident;
  busy: boolean;
  cancel: () => void;
  confirm: () => void;
};

function StatusResults({
  page,
  busy,
  select,
  review,
}: {
  page: ReturnType<typeof useStatusPage>;
  busy: boolean;
  select: (incident: PlatformIncident) => void;
  review: Review | null;
}) {
  if (page.readError)
    return (
      <div role="alert" className="status-banner status-unknown">
        <span className="status-dot" aria-hidden="true" />
        <div className="status-banner-text">
          <p className="status-banner-title">{page.readError}</p>
          <p className="status-banner-detail">
            The current status could not be read. Nothing is shown as operational.
          </p>
        </div>
        <button className="secondary-button" disabled={busy} onClick={page.reload}>
          Retry
        </button>
      </div>
    );
  const snapshot = page.snapshot;
  if (!snapshot)
    return (
      <p role="status" className="status-banner status-unknown">
        Loading status…
      </p>
    );
  const count = snapshot.active_count;
  return (
    <>
      <div className={`status-banner status-${snapshot.status}`}>
        <span className="status-dot" aria-hidden="true" />
        <div className="status-banner-text">
          <h2 className="status-banner-title">
            Current status: <span className="status-state">{snapshot.status}</span>
          </h2>
          <p className="status-banner-detail">
            {count === 0
              ? 'No active incidents'
              : `${count} active ${count === 1 ? 'incident' : 'incidents'}`}
          </p>
        </div>
      </div>
      <section className="incident-list" aria-labelledby="active-incidents-heading">
        <h2 id="active-incidents-heading" className="status-section-title">
          Active incidents
        </h2>
        {!snapshot.incidents.length && (
          <p className="incident-empty">No active incidents on this page.</p>
        )}
        {snapshot.incidents.map(incident => (
          <IncidentCard
            key={incident.id}
            incident={incident}
            snapshot={snapshot}
            busy={busy}
            select={select}
            review={review?.target.id === incident.id ? review : null}
          />
        ))}
      </section>
      {(page.cursor || snapshot.next_cursor) && (
        <div className="status-pagination">
          {page.cursor && (
            <button className="secondary-button" disabled={busy} onClick={page.refresh}>
              First page
            </button>
          )}
          {snapshot.next_cursor && (
            <button
              className="secondary-button"
              disabled={busy}
              onClick={() => page.setCursor(snapshot.next_cursor)}
            >
              Next page
            </button>
          )}
        </div>
      )}
    </>
  );
}

function IncidentCard({
  incident,
  snapshot,
  busy,
  select,
  review,
}: {
  incident: PlatformIncident;
  snapshot: PlatformSnapshot;
  busy: boolean;
  select: (incident: PlatformIncident) => void;
  review: Review | null;
}) {
  return (
    <article className={`incident-card incident-${incident.kind}`}>
      <header className="incident-header">
        <span className={`kind-badge kind-${incident.kind}`}>{incident.kind}</span>
        <time className="incident-time" dateTime={incident.created_at}>
          {timeFormat.format(new Date(incident.created_at))}
        </time>
      </header>
      <h3 className="incident-title">{incident.title}</h3>
      <p className="incident-description">{incident.description}</p>
      <ul className="service-tags" aria-label="Affected services">
        {incident.services.map(id => (
          <li key={id}>
            {snapshot.services.find(service => service.id === id)?.name ?? id}
          </li>
        ))}
      </ul>
      {review ? (
        <ResolutionReview review={review} />
      ) : (
        <div className="incident-actions">
          <button
            className="secondary-button"
            disabled={busy}
            aria-label={`Resolve ${incident.title}`}
            onClick={() => select(incident)}
          >
            Resolve
          </button>
        </div>
      )}
    </article>
  );
}

function ResolutionReview({ review }: { review: Review }) {
  return (
    <div className="confirm-panel" role="group" aria-label="Confirm resolution">
      <p className="confirm-title">Resolve “{review.target.title}”?</p>
      <p className="confirm-detail">
        The notice disappears after clients successfully refresh. Repeating resolution is
        safe.
      </p>
      <div className="confirm-actions">
        <button disabled={review.busy} onClick={review.confirm}>
          {review.busy ? 'Resolving…' : 'Confirm resolution'}
        </button>
        <button
          className="secondary-button"
          disabled={review.busy}
          onClick={review.cancel}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
