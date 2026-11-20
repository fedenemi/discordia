import { useLiveRefresh } from '../live/LiveGatewayProvider';
import { refreshProfileSummaries } from './profileRefresh';

/** Event that Users sends to every session when an account edits its public profile. */
export const PROFILE_UPDATED = 'user.profile.updated';

/**
 * Re-read displayed names, avatars and statuses when someone edits their
 * profile. The event carries only the account identifier, so the existing
 * readers fetch the new values and Users keeps applying its visibility rules.
 * Subscribers coalesce the signal and re-read only what they are showing; the
 * forced flag bypasses an in-flight read that may predate the edit. Mount once
 * inside the live gateway provider.
 */
export function LiveProfileRefresh() {
  useLiveRefresh([PROFILE_UPDATED], () => refreshProfileSummaries(true));
  return null;
}
