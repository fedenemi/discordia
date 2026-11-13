import { useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { ServerDeletion } from '../servers/ServerDeletion';
import { ServerSuspension } from '../servers/ServerSuspension';
import type { ServerSummary } from '../servers/servers';
import {
  ModerationActionList,
  OwnerSection,
  ReportList,
  UserLink,
  UtcTime,
} from './Evidence';
import {
  readServerActivity,
  readServerDossier,
  type ServerActivity,
  type ServerDossier,
} from './investigations';
import { useOwnerRead } from './useOwnerRead';
import './investigations.css';

type Action = { kind: 'suspension' | 'deletion'; server: ServerSummary };

/**
 * Compose a server's dossier from Servers and Communications. Suspension and
 * deletion reuse the directory's confirmed flows with a fixed snapshot; Servers
 * rechecks staff authority for every command. After an accepted deletion the
 * dossier is not reloaded, because the server is intentionally no longer readable.
 */
export function ServerInvestigation({ serverId }: { serverId: string }) {
  const dossier = useOwnerRead(readServerDossier, serverId);
  const activity = useOwnerRead(readServerActivity, serverId);
  const [action, setAction] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [deleted, setDeleted] = useState(false);
  const navigate = useNavigate();
  return (
    <div className="dossier">
      {notice && <p role="status">{notice}</p>}
      <OwnerSection
        title="Server"
        subject="This server"
        read={dossier.result}
        onRetry={dossier.reload}
      >
        {value => (
          <ServerEvidence
            dossier={value}
            disabled={busy || deleted || action !== null}
            onSelect={kind => setAction({ kind, server: summary(value) })}
          />
        )}
      </OwnerSection>
      <ActionPanel
        action={action}
        busy={busy}
        onBusy={setBusy}
        onClose={() => (deleted ? navigate('/servers') : setAction(null))}
        onDeleted={() => setDeleted(true)}
        onSuspensionComplete={message => {
          setAction(null);
          setNotice(message);
          dossier.reload();
        }}
      />
      <OwnerSection
        title="Messaging activity"
        subject="Messaging activity"
        read={activity.result}
        onRetry={activity.reload}
      >
        {value => <ActivityTable activity={value} />}
      </OwnerSection>
    </div>
  );
}

function ActionPanel(props: {
  action: Action | null;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onClose: () => void;
  onDeleted: () => void;
  onSuspensionComplete: (message: string) => void;
}) {
  const { action } = props;
  if (action?.kind === 'suspension')
    return (
      <ServerSuspension
        server={action.server}
        busy={props.busy}
        onBusy={props.onBusy}
        onCancel={props.onClose}
        onComplete={props.onSuspensionComplete}
      />
    );
  if (action?.kind === 'deletion')
    return (
      <ServerDeletion
        key={action.server.id}
        server={action.server}
        onAccepted={props.onDeleted}
        onClose={props.onClose}
      />
    );
  return null;
}

function summary(dossier: ServerDossier): ServerSummary {
  const { server } = dossier;
  return {
    id: server.id,
    name: server.name,
    memberCount: server.memberCount,
    createdAt: server.createdAt,
    suspendedAt: server.suspendedAt,
  };
}

function ServerEvidence({
  dossier,
  disabled,
  onSelect,
}: {
  dossier: ServerDossier;
  disabled: boolean;
  onSelect: (kind: Action['kind']) => void;
}) {
  const { server } = dossier;
  return (
    <>
      <ServerFacts server={server} />
      <div className="dossier-actions">
        <button
          className="secondary-button"
          disabled={disabled}
          onClick={() => onSelect('suspension')}
        >
          {server.suspendedAt === null ? 'Suspend server' : 'Reactivate server'}
        </button>
        <button
          className="secondary-button"
          disabled={disabled}
          aria-label={`Delete ${server.name}`}
          onClick={() => onSelect('deletion')}
        >
          Delete server
        </button>
      </div>
      <h3>Reports</h3>
      <ReportList
        reports={dossier.reports}
        more={dossier.moreReports}
        showServer={false}
      />
      <h3>Moderation actions</h3>
      <ModerationActionList
        actions={dossier.moderationActions}
        more={dossier.moreModerationActions}
      />
    </>
  );
}

function ServerFacts({ server }: { server: ServerDossier['server'] }) {
  return (
    <dl className="dossier-facts">
      <dt>Name</dt>
      <dd>{server.name}</dd>
      <dt>Server ID</dt>
      <dd>
        <code>{server.id}</code>
      </dd>
      <dt>Status</dt>
      <dd>{server.suspendedAt === null ? 'Active' : 'Suspended'}</dd>
      <dt>Created</dt>
      <dd>
        <UtcTime value={server.createdAt} />
      </dd>
      <dt>Members</dt>
      <dd>{server.memberCount.toLocaleString()}</dd>
      <dt>Owner</dt>
      <dd>{server.ownerUserId ? <UserLink userId={server.ownerUserId} /> : 'None'}</dd>
    </dl>
  );
}

function ActivityTable({ activity }: { activity: ServerActivity }) {
  const days = activity.days.filter(day => day.messages || day.activeMembers).reverse();
  return (
    <>
      <p>
        Last 30 UTC days ({activity.startDate} to {activity.endDate}):{' '}
        <strong>{activity.messagesSent ?? 'Unavailable'}</strong> messages sent by{' '}
        <strong>{activity.activeMembers ?? 'unavailable'}</strong> active members.
      </p>
      {!activity.complete && (
        <p className="dossier-note">
          Partial data · tracking since <UtcTime value={activity.coverageStartedAt} />
        </p>
      )}
      {days.length ? (
        <DailyTable days={days} />
      ) : (
        <p>No messaging activity in this period.</p>
      )}
    </>
  );
}

function DailyTable({ days }: { days: ServerActivity['days'] }) {
  return (
    <div
      className="dossier-table-scroll"
      tabIndex={0}
      role="region"
      aria-label="Daily activity"
    >
      <table className="dossier-table">
        <caption className="dossier-caption">Days with activity, newest first</caption>
        <thead>
          <tr>
            <th scope="col">Day (UTC)</th>
            <th scope="col">Messages</th>
            <th scope="col">Active members</th>
          </tr>
        </thead>
        <tbody>
          {days.map(day => (
            <tr key={day.date}>
              <td>
                <time dateTime={day.date}>{day.date}</time>
              </td>
              <td>{day.messages ?? '—'}</td>
              <td>{day.activeMembers ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
