import { RoleError } from './roles';

/** Channel exceptions cannot grant server-wide management or administrator powers. */
export const CHANNEL_OVERRIDE_PERMISSIONS = [
  'add_reactions',
  'connect_voice',
  'manage_messages',
  'send_messages',
  'speak',
  'view_channels',
] as const;

export type ChannelOverridePermission =
  (typeof CHANNEL_OVERRIDE_PERMISSIONS)[number];
export type ChannelPermissionChoice = 'inherit' | 'allow' | 'deny';
export type ChannelOverrideChoices = Readonly<
  Record<ChannelOverridePermission, ChannelPermissionChoice>
>;
export type ChannelRoleOverrideScope = Readonly<{
  serverId: string;
  channelId: string;
  roleId: string;
}>;

/** The channel-wide edit revision is independent of the server access revision.
 * Both stay decimal strings: converting a signed-64-bit revision to Number can
 * silently change the value sent back to Servers. Neither revision grants access.
 */
export type ChannelRoleOverrides = ChannelRoleOverrideScope &
  Readonly<{
    allow: readonly ChannelOverridePermission[];
    deny: readonly ChannelOverridePermission[];
    version: string;
    accessVersion: string;
  }>;
export type ReplaceChannelRoleOverrides = Readonly<{
  allow: readonly ChannelOverridePermission[];
  deny: readonly ChannelOverridePermission[];
  version: string;
}>;

/** One resource read and complete replacement suffice for editing and resetting.
 * Empty allow/deny sets restore inheritance. Servers owns effective permission
 * evaluation; clients must not combine roles or treat an editor as authority.
 */
export type ChannelRoleOverridesAdapter = Readonly<{
  read(
    scope: ChannelRoleOverrideScope,
    signal: AbortSignal,
  ): Promise<ChannelRoleOverrides>;
  replace(
    scope: ChannelRoleOverrideScope,
    input: ReplaceChannelRoleOverrides,
    signal: AbortSignal,
  ): Promise<ChannelRoleOverrides>;
}>;

export function inheritedChannelChoices(): ChannelOverrideChoices {
  return Object.fromEntries(
    CHANNEL_OVERRIDE_PERMISSIONS.map((permission) => [permission, 'inherit']),
  ) as ChannelOverrideChoices;
}

export function channelOverrideChoices(
  value: Pick<ChannelRoleOverrides, 'allow' | 'deny'>,
): ChannelOverrideChoices {
  return Object.fromEntries(
    CHANNEL_OVERRIDE_PERMISSIONS.map((permission) => [
      permission,
      value.deny.includes(permission)
        ? 'deny'
        : value.allow.includes(permission)
          ? 'allow'
          : 'inherit',
    ]),
  ) as ChannelOverrideChoices;
}

/** Map the draft only; this does not calculate anyone's effective permissions. */
export function channelOverrideReplacement(
  choices: ChannelOverrideChoices,
  version: string,
): ReplaceChannelRoleOverrides {
  return {
    version,
    allow: CHANNEL_OVERRIDE_PERMISSIONS.filter(
      (key) => choices[key] === 'allow',
    ),
    deny: CHANNEL_OVERRIDE_PERMISSIONS.filter((key) => choices[key] === 'deny'),
  };
}

export function isChannelOverrideRevision(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[1-9][0-9]{0,18}$/.test(value) &&
    BigInt(value) <= 9223372036854775807n
  );
}

function permissions(value: unknown): value is ChannelOverridePermission[] {
  return (
    Array.isArray(value) &&
    value.length <= 100 &&
    value.every((entry) => CHANNEL_OVERRIDE_PERMISSIONS.includes(entry))
  );
}

/** Reject overlapping sets and unknown grants before any mutation is sent. */
export function validateChannelOverrideReplacement(
  value: unknown,
): asserts value is ReplaceChannelRoleOverrides {
  const input = value as ReplaceChannelRoleOverrides | null;
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some(
      (key) => !['version', 'allow', 'deny'].includes(key),
    ) ||
    !isChannelOverrideRevision(input.version) ||
    !permissions(input.allow) ||
    !permissions(input.deny) ||
    input.allow.some((permission) => input.deny.includes(permission))
  )
    throw new RoleError('invalid_input');
}
