import { useLiveEvent, useLiveResync } from '../live/LiveGatewayProvider';

type AssignmentView = Readonly<{
  /** Account whose assignments are shown; unknown until the first read. */
  userId?: string | null;
  loaded: boolean;
  loading: boolean;
  busy: boolean;
  uncertain: boolean;
}>;

/**
 * Read one member's role assignments again when Servers announces that this
 * member's roles changed, or when the session socket asks for a re-read.
 *
 * The event names the account, so a change to any other member is ignored. A
 * change made here is left alone while it is in flight or its outcome is
 * unknown: the read that follows it is the probe that decides what was saved,
 * and a live re-read in between would be mistaken for that probe.
 */
export function useLiveMemberRoleAssignments(
  serverId: string,
  view: AssignmentView,
  refresh: () => Promise<void> | void,
): void {
  const idle = view.loaded && !view.loading && !view.busy && !view.uncertain;
  useLiveEvent('server.member.roles_updated', (dispatch) => {
    if (
      idle &&
      dispatch.serverId === serverId &&
      view.userId &&
      dispatch.data.user_id === view.userId
    )
      void refresh();
  });
  useLiveResync((resync) => {
    if (idle && (!resync.serverId || resync.serverId === serverId))
      void refresh();
  });
}
