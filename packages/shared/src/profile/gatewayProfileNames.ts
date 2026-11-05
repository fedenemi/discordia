import { isValidProfileStatus } from './profile';
import { getActiveSession } from '../auth/activeSession';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ProfileNamesReader = ((
  userIds: readonly string[],
  signal: AbortSignal,
) => Promise<ReadonlyMap<string, string>>) &
  Readonly<{
    /** Reuse this reader's transport for member metadata without a second request. */
    readSummaries?: ProfileSummariesReader;
  }>;

export type ProfileSummary = Readonly<{
  displayName: string;
  customStatus?: string;
  avatarUrl: string | null;
}>;
export type ProfileSummariesReader = (
  userIds: readonly string[],
  signal: AbortSignal,
) => Promise<ReadonlyMap<string, ProfileSummary>>;

function parseNames(value: unknown, requested: readonly string[]) {
  if (!Array.isArray(value) || value.length > requested.length)
    throw new Error('Invalid profile names response');
  const names = new Map<string, ProfileSummary>();
  for (const item of value) {
    if (!item || typeof item !== 'object')
      throw new Error('Invalid profile name');
    const { user_id: userId, name, avatar, custom_status: customStatus } = item;
    if (
      (customStatus !== undefined && !isValidProfileStatus(customStatus)) ||
      typeof userId !== 'string' ||
      !requested.includes(userId) ||
      names.has(userId) ||
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 100 ||
      (avatar !== undefined && avatar !== null && typeof avatar !== 'string')
    )
      throw new Error('Invalid profile name');
    names.set(userId, {
      displayName: name,
      avatarUrl: avatar ?? null,
      ...(customStatus !== undefined ? { customStatus } : {}),
    });
  }
  return names;
}

async function readBatch(
  url: string,
  batch: readonly string[],
  signal: AbortSignal,
  fetchImplementation: typeof fetch,
) {
  const token = getActiveSession()?.accessToken;
  if (!token || signal.aborted) throw new Error('Session unavailable');
  // React Native does not guarantee AbortSignal.any/timeout; use its AbortController.
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, 10_000);
  try {
    const response = await fetchImplementation(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ user_ids: batch }),
      signal: controller.signal,
    });
    if (response.status !== 200) throw new Error('Profile names unavailable');
    return parseNames(await response.json(), batch);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

/**
 * Resolve only explicit Users IDs through Gateway, never temporary participant IDs.
 * Deduplicate before splitting into the published 50-ID batches. Unknown profiles
 * stay absent; there is no public-profile fallback or persistent name cache.
 * Cancellation and a ten-second deadline bound each HTTP read. Authorization uses
 * the current in-memory access token, not refresh credentials or client identity.
 */
export function createGatewayProfileNamesReader(
  apiBaseUrl: string,
  fetchImplementation: typeof fetch = globalThis.fetch,
): ProfileNamesReader {
  const summaries = createGatewayProfileSummariesReader(
    apiBaseUrl,
    fetchImplementation,
  );
  const reader: ProfileNamesReader = async (ids, signal) =>
    new Map(
      [...(await summaries(ids, signal))].map(([id, profile]) => [
        id,
        profile.displayName,
      ]),
    );
  return Object.assign(reader, { readSummaries: summaries });
}

/** Read additive identity fields; old name-only deployments have no avatar.
 * Capture the login, not its rotating token, across all batches and completions.
 * A replacement login cannot receive results requested by its predecessor.
 */
export function createGatewayProfileSummariesReader(
  apiBaseUrl: string,
  fetchImplementation: typeof fetch = globalThis.fetch,
): ProfileSummariesReader {
  return async (userIds, signal) => {
    const identity = getActiveSession()?.identity;
    const current = () => {
      const next = getActiveSession()?.identity;
      if (
        signal.aborted ||
        !identity ||
        identity.userId !== next?.userId ||
        identity.sessionId !== next?.sessionId
      )
        throw new Error('Session unavailable');
    };
    const ids = [...new Set(userIds)];
    if (ids.some((id) => !uuid.test(id))) throw new Error('Invalid user ID');
    const names = new Map<string, ProfileSummary>();
    for (let index = 0; index < ids.length; index += 50) {
      current();
      const batch = ids.slice(index, index + 50);
      const result = await readBatch(
        `${apiBaseUrl.replace(/\/$/, '')}/api/v1/users/profile-names`,
        batch,
        signal,
        fetchImplementation,
      );
      current();
      for (const [id, name] of result) names.set(id, name);
    }
    return names;
  };
}
