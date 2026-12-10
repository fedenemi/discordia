import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

import {
  actionLabel,
  investigationMessage,
  type ModerationAction,
  type Report,
} from './investigations';
import type { OwnerRead } from './useOwnerRead';

/** Show UTC timestamps explicitly so investigators compare the same instant. */
export function UtcTime({
  value,
  dateOnly = false,
}: {
  value: string;
  dateOnly?: boolean;
}) {
  const iso = new Date(value).toISOString();
  return (
    <time dateTime={value}>
      {dateOnly ? iso.slice(0, 10) : `${iso.slice(0, 16).replace('T', ' ')} UTC`}
    </time>
  );
}

export function UserLink({ userId }: { userId: string }) {
  return (
    <Link to={`/users/${userId}`} className="evidence-id">
      {userId}
    </Link>
  );
}

export function ServerLink({ serverId, name }: { serverId: string; name?: string }) {
  return (
    <Link to={`/servers/${serverId}`} className={name ? undefined : 'evidence-id'}>
      {name ?? serverId}
    </Link>
  );
}

/**
 * Render one owner's part of a dossier. Loading and failure stay local to this
 * section, so an unavailable owner never hides evidence the others returned.
 */
export function OwnerSection<T>({
  title,
  subject,
  read,
  onRetry,
  children,
}: {
  title: string;
  subject: string;
  read: OwnerRead<T>;
  onRetry: () => void;
  children: (value: T) => ReactNode;
}) {
  return (
    <section
      className="dossier-section"
      aria-label={title}
      aria-busy={read.state === 'loading'}
    >
      <h2>{title}</h2>
      {read.state === 'loading' && <p role="status">Loading {title.toLowerCase()}…</p>}
      {read.state === 'error' && (
        <div className="dossier-error">
          <p role="alert" className="error-message">
            {investigationMessage(read.error, subject)}
          </p>
          <button className="secondary-button" onClick={onRetry}>
            Retry {title.toLowerCase()}
          </button>
        </div>
      )}
      {read.state === 'ready' && children(read.value)}
    </section>
  );
}

export function MoreNotice({ more, noun }: { more: boolean; noun: string }) {
  if (!more) return null;
  return <p className="dossier-note">Only the newest {noun} are shown.</p>;
}

function ReportTarget({ report }: { report: Report }) {
  if (report.target.type === 'user')
    return (
      <>
        User <UserLink userId={report.target.userId} />
      </>
    );
  return (
    <>
      Message <code>{report.target.messageId}</code> by{' '}
      <UserLink userId={report.target.authorUserId} />
    </>
  );
}

export function ReportList({
  reports,
  more,
  showServer,
}: {
  reports: Report[];
  more: boolean;
  showServer: boolean;
}) {
  if (!reports.length) return <p>No reports.</p>;
  return (
    <>
      <ul className="evidence-list" aria-label="Reports">
        {reports.map(report => (
          <li key={report.id}>
            <p className="evidence-heading">
              <span className={`report-status report-${report.status}`}>
                {report.status}
              </span>
              <UtcTime value={report.createdAt} />
              {showServer && (
                <>
                  {' · '}server <ServerLink serverId={report.serverId} />
                </>
              )}
            </p>
            <p className="report-reason">“{report.reason}”</p>
            <p>
              Target: <ReportTarget report={report} />
            </p>
            <p>
              Reported by <UserLink userId={report.reporterUserId} />
              {report.resolvedAt && report.resolvedByUserId && (
                <>
                  {' · '}resolved <UtcTime value={report.resolvedAt} /> by{' '}
                  <UserLink userId={report.resolvedByUserId} />
                </>
              )}
            </p>
          </li>
        ))}
      </ul>
      <MoreNotice more={more} noun="20 reports" />
    </>
  );
}

export function ModerationActionList({
  actions,
  more,
}: {
  actions: ModerationAction[];
  more: boolean;
}) {
  if (!actions.length) return <p>No moderation actions.</p>;
  return (
    <>
      <ul className="evidence-list" aria-label="Moderation actions">
        {actions.map(entry => (
          <li key={entry.id}>
            <p className="evidence-heading">
              <strong>{actionLabel(entry.action)}</strong>
              <UtcTime value={entry.occurredAt} />
              {entry.serverId && (
                <>
                  {' · '}server <ServerLink serverId={entry.serverId} />
                </>
              )}
            </p>
            <p>
              By <UserLink userId={entry.actorUserId} /> on{' '}
              <UserLink userId={entry.targetUserId} />
              {entry.messageId && (
                <>
                  {' · '}message <code>{entry.messageId}</code>
                </>
              )}
            </p>
          </li>
        ))}
      </ul>
      <MoreNotice more={more} noun="20 actions" />
    </>
  );
}
