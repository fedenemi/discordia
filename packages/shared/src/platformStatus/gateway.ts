import { getActiveSession } from '../auth/activeSession';
import {
  isIncidentId,
  parsePlatformSnapshot,
  type PlatformSnapshot,
} from './contract';

export type PlatformStatusReader = (
  cursor: string | null,
  signal: AbortSignal,
) => Promise<PlatformSnapshot>;

/** Reuse the existing session owner; this reader neither rotates refresh tokens
 * nor clears login on transport failure. A replacement login retires old reads. */
export function createGatewayPlatformStatusReader(
  apiBaseUrl: string,
  fetcher: typeof fetch = fetch,
): PlatformStatusReader {
  const root = apiBaseUrl.replace(/\/$/, '');
  return (cursor, signal) => readStatus(root, fetcher, cursor, signal);
}

async function readStatus(
  root: string,
  fetcher: typeof fetch,
  cursor: string | null,
  signal: AbortSignal,
): Promise<PlatformSnapshot> {
  const session = getActiveSession();
  if (!session || (cursor !== null && !isIncidentId(cursor)))
    throw new Error('platform_status_unavailable');
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener('abort', cancel, { once: true });
  if (signal.aborted) cancel();
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      cancel();
      reject(new Error('platform_status_unavailable'));
    }, 8000);
  });
  try {
    const request = fetchSnapshot(
      root,
      fetcher,
      cursor,
      session.accessToken,
      controller.signal,
    );
    const result = await Promise.race([request, timeout]);
    const current = getActiveSession();
    if (
      controller.signal.aborted ||
      current?.identity.sessionId !== session.identity.sessionId ||
      current?.identity.userId !== session.identity.userId
    )
      throw new Error('platform_status_unavailable');
    return result;
  } finally {
    clearTimeout(timer!);
    signal.removeEventListener('abort', cancel);
  }
}

async function fetchSnapshot(
  root: string,
  fetcher: typeof fetch,
  cursor: string | null,
  token: string,
  signal: AbortSignal,
) {
  return fetcher(
    `${root}/api/v1/platform-status${cursor ? `?cursor=${cursor}` : ''}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      signal,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
    },
  ).then(async (response) => {
    if (response.status !== 200) throw new Error('platform_status_unavailable');
    return parsePlatformSnapshot(await response.json());
  });
}
