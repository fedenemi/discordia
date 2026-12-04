/** Detached public values only; own-profile and message DTOs never cross this port. */
export type PublicProfileData = Readonly<{
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  description: string;
}>;
export type MutualServer = Readonly<{
  id: string;
  name: string;
  iconUrl: string | null;
}>;
export type MutualServersPage = Readonly<{
  servers: readonly MutualServer[];
  nextCursor: string | null;
}>;
export type PublicProfileAdapter = Readonly<{
  readProfile(target: string, signal: AbortSignal): Promise<PublicProfileData>;
  readCustomStatus?(
    target: string,
    signal: AbortSignal,
  ): Promise<string | undefined>;
  readMutualServers(
    target: string,
    cursor: string | null,
    signal: AbortSignal,
  ): Promise<MutualServersPage>;
}>;
export class PublicProfileError extends Error {
  constructor(
    readonly code:
      'not_found' | 'unavailable' | 'unexpected_response' | 'cursor_expired',
  ) {
    super('Public profile read unavailable');
    this.name = 'PublicProfileError';
  }
}
export function isPublicProfileId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
  );
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new PublicProfileError('unexpected_response');
  return value as Record<string, unknown>;
}
function text(value: unknown, limit: number, empty = false): string {
  if (
    typeof value !== 'string' ||
    (!empty && !value.trim()) ||
    [...value].length > limit
  )
    throw new PublicProfileError('unexpected_response');
  return value;
}
function image(value: unknown): string | null {
  if (value === null) return null;
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    !/^https?:\/\//i.test(value)
  )
    throw new PublicProfileError('unexpected_response');
  return value;
}
export function parsePublicProfile(
  value: unknown,
  requested: string,
): PublicProfileData {
  const item = object(value);
  if (!isPublicProfileId(requested) || item.user_id !== requested)
    throw new PublicProfileError('unexpected_response');
  return {
    userId: requested,
    displayName: text(item.name, 100),
    avatarUrl: image(item.avatar),
    description: text(item.description, 500, true),
  };
}
export function parseMutualServersPage(value: unknown): MutualServersPage {
  const page = object(value),
    seen = new Set<string>();
  if (
    !Array.isArray(page.servers) ||
    page.servers.length > 25 ||
    (page.next_cursor !== null && !isPublicProfileId(page.next_cursor))
  )
    throw new PublicProfileError('unexpected_response');
  const servers = page.servers.map((value) => {
    const item = object(value);
    if (!isPublicProfileId(item.id) || seen.has(item.id))
      throw new PublicProfileError('unexpected_response');
    seen.add(item.id);
    return {
      id: item.id,
      name: text(item.name, 100),
      iconUrl: image(item.icon_url),
    };
  });
  if (!servers.length && page.next_cursor !== null)
    throw new PublicProfileError('unexpected_response');
  return { servers, nextCursor: page.next_cursor as string | null };
}
