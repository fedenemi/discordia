import { useState } from 'react';

import type { UserSummary } from '../users/directory';
import { UserReactivation } from '../users/UserReactivation';
import { UserSuspension } from '../users/UserSuspension';
import {
  ModerationActionList,
  MoreNotice,
  OwnerSection,
  ReportList,
  ServerLink,
  UserLink,
  UtcTime,
} from './Evidence';
import {
  actionLabel,
  readUserAccount,
  readUserCommunity,
  type UserAccountDossier,
  type UserCommunityDossier,
} from './investigations';
import { useOwnerRead } from './useOwnerRead';
import './investigations.css';

/**
 * Compose a user's dossier from Users and Servers. Each owner loads and fails
 * independently. Suspension and reactivation reuse the directory's confirmation
 * flows with a fixed snapshot of the reviewed account, so a later reload cannot
 * change the target or turn a reviewed suspension into a reactivation.
 */
export function UserInvestigation({ userId }: { userId: string }) {
  const account = useOwnerRead(readUserAccount, userId);
  const community = useOwnerRead(readUserCommunity, userId);
  const [reviewing, setReviewing] = useState<UserSummary | null>(null);
  return (
    <div className="dossier">
      <OwnerSection
        title="Account"
        subject="This account"
        read={account.result}
        onRetry={account.reload}
      >
        {value => (
          <AccountDetails
            dossier={value}
            disabled={reviewing !== null}
            onReview={() =>
              setReviewing({
                id: value.account.id,
                email: value.account.email,
                name: value.account.name,
                status: value.account.status,
                created_at: value.account.createdAt,
              })
            }
          />
        )}
      </OwnerSection>
      {reviewing?.status === 'active' && (
        <UserSuspension
          key={reviewing.id}
          user={reviewing}
          onClose={() => setReviewing(null)}
          onSuspended={account.reload}
        />
      )}
      {reviewing?.status === 'suspended' && (
        <UserReactivation
          key={reviewing.id}
          user={reviewing}
          onClose={() => setReviewing(null)}
          onReactivated={account.reload}
        />
      )}
      <OwnerSection
        title="Community"
        subject="Community evidence"
        read={community.result}
        onRetry={community.reload}
      >
        {value => <CommunityEvidence dossier={value} />}
      </OwnerSection>
    </div>
  );
}

function AccountDetails({
  dossier,
  disabled,
  onReview,
}: {
  dossier: UserAccountDossier;
  disabled: boolean;
  onReview: () => void;
}) {
  const { account } = dossier;
  return (
    <>
      <dl className="dossier-facts">
        <dt>Name</dt>
        <dd>{account.name}</dd>
        <dt>Email</dt>
        <dd>{account.email}</dd>
        <dt>User ID</dt>
        <dd>
          <code>{account.id}</code>
        </dd>
        <dt>Account status</dt>
        <dd>{account.status === 'active' ? 'Active' : 'Suspended'}</dd>
        <dt>Registered</dt>
        <dd>
          <UtcTime value={account.createdAt} />
        </dd>
      </dl>
      <button
        className="secondary-button"
        disabled={disabled}
        aria-label={`${account.status === 'active' ? 'Suspend' : 'Reactivate'} ${account.email}`}
        onClick={onReview}
      >
        {account.status === 'active' ? 'Suspend account' : 'Reactivate account'}
      </button>
      <h3>Recent activity</h3>
      <ActivitySummary activity={dossier.activity} />
      <h3>Platform actions</h3>
      <AccountActions dossier={dossier} />
    </>
  );
}

function ActivitySummary({ activity }: { activity: UserAccountDossier['activity'] }) {
  const windowStart = Date.parse(`${activity.startDate}T00:00:00Z`);
  const partial =
    activity.trackingStartedAt !== null &&
    Date.parse(activity.trackingStartedAt) > windowStart;
  return (
    <>
      <p>
        Active on <strong>{activity.activeDays.length}</strong> of the last 30 UTC days (
        {activity.startDate} to {activity.endDate}).
        {activity.activeDays[0] && (
          <>
            {' '}
            Last active on{' '}
            <time dateTime={activity.activeDays[0]}>{activity.activeDays[0]}</time>.
          </>
        )}
      </p>
      {activity.activeDays.length > 0 && (
        <p className="activity-days">
          {activity.activeDays.map(day => (
            <time key={day} dateTime={day}>
              {day}
            </time>
          ))}
        </p>
      )}
      {activity.trackingStartedAt === null && (
        <p className="dossier-note">Activity tracking has not started.</p>
      )}
      {partial && activity.trackingStartedAt && (
        <p className="dossier-note">
          Partial window · tracking since <UtcTime value={activity.trackingStartedAt} />
        </p>
      )}
    </>
  );
}

function AccountActions({ dossier }: { dossier: UserAccountDossier }) {
  if (!dossier.accountActions.length) return <p>No platform actions.</p>;
  return (
    <>
      <ul className="evidence-list" aria-label="Platform actions">
        {dossier.accountActions.map(entry => (
          <li key={entry.id}>
            <p className="evidence-heading">
              <strong>{actionLabel(entry.action)}</strong>
              <UtcTime value={entry.createdAt} />
            </p>
            <p>
              {entry.actorUserId ? (
                <>
                  By {entry.actorName ?? 'staff'} <UserLink userId={entry.actorUserId} />
                </>
              ) : (
                'Recorded during platform bootstrap'
              )}
            </p>
          </li>
        ))}
      </ul>
      <MoreNotice more={dossier.moreAccountActions} noun="20 platform actions" />
    </>
  );
}

function CommunityEvidence({ dossier }: { dossier: UserCommunityDossier }) {
  return (
    <>
      <h3>Servers</h3>
      {dossier.memberships.length ? (
        <ul className="evidence-list" aria-label="Server memberships">
          {dossier.memberships.map(membership => (
            <li key={membership.serverId}>
              <p className="evidence-heading">
                <ServerLink serverId={membership.serverId} name={membership.serverName} />
                {membership.isOwner && <span className="dossier-tag">Owner</span>}
                {membership.suspendedAt && <span className="dossier-tag">Suspended</span>}
              </p>
              <p>
                Joined <UtcTime value={membership.joinedAt} />
              </p>
            </li>
          ))}
        </ul>
      ) : (
        <p>Not a member of any server.</p>
      )}
      <MoreNotice more={dossier.moreMemberships} noun="50 memberships" />
      <h3>Reports received</h3>
      <ReportList reports={dossier.reports} more={dossier.moreReports} showServer />
      <h3>Moderation actions received</h3>
      <ModerationActionList
        actions={dossier.moderationActions}
        more={dossier.moreModerationActions}
      />
    </>
  );
}
