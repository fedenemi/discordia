import type { RolePermission } from './roles';

/** A current server membership row. The membership UUID distinguishes a
 * leave-and-rejoin incarnation even when its user UUID is unchanged.
 */
export type ServerMemberRef = Readonly<{
  membershipId: string;
  userId: string;
}>;

/** One bounded current-member page. `accessVersion` is a string because the
 * owning service returns a signed-bigint revision that JavaScript numbers
 * cannot always represent exactly.
 */
export type ServerMemberPage = Readonly<{
  serverId: string;
  accessVersion: string;
  members: readonly ServerMemberRef[];
  nextCursor: string | null;
}>;

/** Servers' current server-level grant and mute presentation. These values
 * help explain role management state; they do not authorize another request or
 * describe channel-specific permission checks.
 */
export type MemberPermissionPresentation = Readonly<{
  scope: 'server';
  explicitGrants: readonly RolePermission[];
  isOwner: boolean;
  isAdministrator: boolean;
  eligibility: Readonly<
    Record<
      Exclude<
        RolePermission,
        'administrator' | 'add_reactions' | 'mention_everyone' | 'manage_emojis'
      >,
      boolean
    > & { add_reactions?: boolean; mention_everyone?: boolean }
  >;
  restrictedPermissions: readonly ('send_messages' | 'speak')[];
  muteExpiresAt: string | null;
  evaluatedAt: string;
}>;

/** One bounded page for a selected membership incarnation. Assignment pages
 * share an exact server access revision; their permission presentation is a
 * separately timed Servers observation and can change as a mute expires.
 */
export type MemberRolePage = Readonly<{
  serverId: string;
  membershipId: string;
  userId: string;
  accessVersion: string;
  assignedRoleIds: readonly string[];
  permissionPresentation: MemberPermissionPresentation;
  nextCursor: string | null;
}>;

/** A checked pair-operation acknowledgement. The wire counter is a JSON
 * number, so the adapter accepts only safe positive integers before converting
 * it to the lossless string form used by reads.
 */
export type MemberRoleChangeResult = Readonly<{
  serverId: string;
  membershipId: string;
  roleId: string;
  assigned: boolean;
  accessVersion: string;
}>;

/** The member-management boundary used by Shared consumers. Servers checks
 * current membership and authority for every page and pair mutation; neither
 * this adapter nor returned permission metadata decides access locally.
 */
export type MemberRolesAdapter = Readonly<{
  listMembers(
    serverId: string,
    cursor: string | null,
    signal: AbortSignal,
  ): Promise<ServerMemberPage>;
  readMemberRoles(
    serverId: string,
    membershipId: string,
    cursor: string | null,
    signal: AbortSignal,
  ): Promise<MemberRolePage>;
  assignRole(
    serverId: string,
    membershipId: string,
    roleId: string,
    signal: AbortSignal,
  ): Promise<MemberRoleChangeResult>;
  removeRole(
    serverId: string,
    membershipId: string,
    roleId: string,
    signal: AbortSignal,
  ): Promise<MemberRoleChangeResult>;
}>;

const MAX_ACCESS_VERSION = '9223372036854775807';

/** Validate a canonical positive signed-bigint string without converting it
 * to `Number`, which would round revisions above JavaScript's safe range.
 */
export function isAccessVersion(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return false;
  return (
    value.length < MAX_ACCESS_VERSION.length ||
    (value.length === MAX_ACCESS_VERSION.length && value <= MAX_ACCESS_VERSION)
  );
}

/** Compare validated decimal revisions by length and then lexically so their
 * ordering remains exact across the full signed 64-bit range.
 */
export function compareAccessVersions(left: string, right: string): number {
  if (left.length !== right.length) return left.length - right.length;
  return left < right ? -1 : left > right ? 1 : 0;
}

/** A bounded opaque cursor can be compared for progress but must never be
 * decoded, re-created, or treated as authorization by the client.
 */
export function isMemberRoleCursor(value: unknown): value is string | null {
  return (
    value === null ||
    (typeof value === 'string' && value.length > 0 && value.length <= 512)
  );
}
