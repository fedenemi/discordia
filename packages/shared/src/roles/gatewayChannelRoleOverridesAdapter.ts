import { requestRoleGateway } from './gatewayRolesAdapter';
import { isCanonicalUuid } from './memberRoleScope';
import { RoleError } from './roles';
import {
  isChannelOverrideRevision,
  validateChannelOverrideReplacement,
  type ChannelRoleOverrides,
  type ChannelRoleOverridesAdapter,
  type ChannelRoleOverrideScope,
  type ReplaceChannelRoleOverrides,
} from './channelRoleOverrides';

function resourcePath(scope: ChannelRoleOverrideScope): string {
  if (![scope.serverId, scope.channelId, scope.roleId].every(isCanonicalUuid))
    throw new RoleError('invalid_input');
  return `/${scope.serverId}/channels/${scope.channelId}/role-overrides/${scope.roleId}`;
}

/** Parse only the documented public fields and bind them to the requested pair.
 * An absent pair is a valid empty configuration, never a made-up revision.
 * The provider returns canonical sets; malformed success is not save evidence.
 */
function parseOverrides(
  value: unknown,
  scope: ChannelRoleOverrideScope,
): ChannelRoleOverrides {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new RoleError('unexpected_response');
  const record = value as Record<string, unknown>;
  const input = {
    allow: record.allow,
    deny: record.deny,
    version: record.version,
  };
  validateChannelOverrideReplacement(input);
  if (
    record.server_id !== scope.serverId ||
    record.channel_id !== scope.channelId ||
    record.role_id !== scope.roleId ||
    !isChannelOverrideRevision(record.access_version) ||
    !canonicalSet(input.allow) ||
    !canonicalSet(input.deny)
  )
    throw new RoleError('unexpected_response');
  return {
    ...scope,
    ...input,
    allow: [...input.allow],
    deny: [...input.deny],
    accessVersion: record.access_version,
  };
}

function canonicalSet(values: readonly string[]): boolean {
  return values.every(
    (entry, index) => index === 0 || entry > values[index - 1],
  );
}

function normalized(
  input: ReplaceChannelRoleOverrides,
): ReplaceChannelRoleOverrides {
  validateChannelOverrideReplacement(input);
  return {
    version: input.version,
    allow: [...new Set(input.allow)].sort(),
    deny: [...new Set(input.deny)].sort(),
  };
}

/** An acknowledgement must describe the requested replacement, not just any
 * valid snapshot. A newer unrelated configuration cannot acknowledge this save.
 */
function acknowledge(
  value: unknown,
  scope: ChannelRoleOverrideScope,
  input: ReplaceChannelRoleOverrides,
): ChannelRoleOverrides {
  try {
    const result = parseOverrides(value, scope);
    if (
      BigInt(result.version) < BigInt(input.version) ||
      JSON.stringify(result.allow) !== JSON.stringify(input.allow) ||
      JSON.stringify(result.deny) !== JSON.stringify(input.deny)
    )
      throw new RoleError('update_uncertain');
    return result;
  } catch {
    throw new RoleError('update_uncertain');
  }
}

/** Public Gateway-only capability for the Servers-owned override contract.
 * Reuse the role transport's current-session checks, whole-response deadline
 * and single-attempt writes. Empty replacement resets inheritance through PUT;
 * a second DELETE path adds no editor behavior. It never refreshes the login.
 */
export function createGatewayChannelRoleOverridesAdapter({
  apiBaseUrl,
  fetch: fetcher = globalThis.fetch,
}: Readonly<{
  apiBaseUrl: string;
  fetch?: typeof fetch;
}>): ChannelRoleOverridesAdapter {
  const base = `${apiBaseUrl.replace(/\/+$/, '')}/api/v1/servers`;
  return {
    async read(scope, signal) {
      const path = resourcePath(scope);
      const value = await requestRoleGateway(fetcher, base, {
        path,
        purpose: 'channelOverrideRead',
        method: 'GET',
        signal,
      });
      try {
        return parseOverrides(value, scope);
      } catch {
        throw new RoleError('unexpected_response');
      }
    },
    async replace(scope, input, signal) {
      const path = resourcePath(scope);
      const body = normalized(input);
      const value = await requestRoleGateway(fetcher, base, {
        path,
        purpose: 'channelOverrideReplacement',
        method: 'PUT',
        signal,
        body,
      });
      return acknowledge(value, scope, body);
    },
  };
}
