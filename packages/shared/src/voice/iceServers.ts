/** One ICE server entry, in the shape both WebRTC implementations accept. */
export type IceServer = Readonly<{
  urls: string | readonly string[];
  username?: string;
  credential?: string;
}>;

/**
 * Public STUN only. It lets peers discover their public address but relays
 * nothing, so two users behind strict NATs still need a TURN server.
 */
export const DEFAULT_ICE_SERVERS: readonly IceServer[] = Object.freeze([
  Object.freeze({ urls: 'stun:stun.l.google.com:19302' }),
]);

const SCHEME = /^(stun|stuns|turn|turns):/;

function isUrl(value: unknown): value is string {
  return typeof value === 'string' && SCHEME.test(value);
}

function parseEntry(value: unknown): IceServer | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { urls, username, credential } = value as Record<string, unknown>;
  const valid = Array.isArray(urls)
    ? urls.length > 0 && urls.every(isUrl)
    : isUrl(urls);
  if (!valid) return undefined;
  if (username !== undefined && typeof username !== 'string') return undefined;
  if (credential !== undefined && typeof credential !== 'string') {
    return undefined;
  }
  return {
    urls: urls as string | string[],
    ...(username === undefined ? {} : { username }),
    ...(credential === undefined ? {} : { credential }),
  };
}

/**
 * ICE servers from a build-time value: a JSON array of
 * `{ urls, username?, credential? }`. This is how a deployment adds its TURN
 * relay without a code change. The value is embedded in the client bundle, so
 * any credential in it is public and must be a restricted, relay-only one.
 *
 * A missing, malformed or empty value falls back to the public STUN default as
 * a whole: a half-applied list would hide a configuration mistake behind calls
 * that only fail for some users.
 */
export function parseIceServers(raw: string | undefined): readonly IceServer[] {
  const text = raw?.trim();
  if (!text) return DEFAULT_ICE_SERVERS;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return DEFAULT_ICE_SERVERS;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return DEFAULT_ICE_SERVERS;
  const servers = parsed.map(parseEntry);
  return servers.every((server) => server !== undefined)
    ? (servers as IceServer[])
    : DEFAULT_ICE_SERVERS;
}
