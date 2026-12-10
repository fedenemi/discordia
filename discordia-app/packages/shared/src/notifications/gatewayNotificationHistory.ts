import { getActiveSession } from '../auth/activeSession';
import {
  NotificationHistoryError,
  parseHistoryPage,
  type NotificationHistoryAdapter,
  type NotificationHistoryItem,
} from './notificationHistory';

/** Bound native fallback text as well as streamed browser responses before parsing metadata. */
async function body(response: Response, signal: AbortSignal): Promise<unknown> {
  const size = Number(response.headers.get('Content-Length') ?? 0);
  if (size > 524288) throw new NotificationHistoryError('unexpected_response');
  const reader = response.body?.getReader?.();
  if (!reader) {
    const text = await response.text();
    if (text.length > 524288 || utf8Size(text) > 524288 || signal.aborted)
      throw new NotificationHistoryError('unexpected_response');
    return JSON.parse(text) as unknown;
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (signal.aborted) throw new NotificationHistoryError('unavailable');
      if (next.done) break;
      length += next.value.byteLength;
      if (length > 524288)
        throw new NotificationHistoryError('unexpected_response');
      chunks.push(next.value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    ) as unknown;
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}
function utf8Size(value: string) {
  let bytes = 0;
  for (const point of value) {
    const code = point.codePointAt(0)!;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return bytes;
}

type Transport = { root: string; fetcher: typeof fetch };
/** Capture immutable login identity; renewing its access token does not retire this request. */
function captureLogin(signal: AbortSignal) {
  const session = getActiveSession();
  const userId = session?.identity.userId,
    sessionId = session?.identity.sessionId;
  const check = () => {
    const identity = getActiveSession()?.identity;
    if (
      !session ||
      signal.aborted ||
      identity?.userId !== userId ||
      identity?.sessionId !== sessionId
    )
      throw new NotificationHistoryError('session_unavailable');
  };
  check();
  return { token: session!.accessToken, check };
}

async function fetchPage(
  transport: Transport,
  kind: NotificationHistoryItem['kind'],
  cursor: string | null,
  signal: AbortSignal,
  token: string,
) {
  const path =
    kind === 'mention'
      ? '/api/v1/notifications/history'
      : '/api/v1/messages/direct-conversations/recent-activity';
  const query = `?limit=25${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
  // Call fetch without a transport receiver: native browser fetch rejects that object.
  const fetcher = transport.fetcher;
  const response = await fetcher(`${transport.root}${path}${query}`, {
    method: 'GET',
    cache: 'no-store',
    signal,
    headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
  });
  if (response.status !== 200)
    throw new NotificationHistoryError(
      response.status === 422 ? 'cursor_expired' : 'unavailable',
    );
  return parseHistoryPage(await body(response, signal), kind);
}

/** Bound the complete read and its body, then fence completion against the captured login. */
async function read(
  transport: Transport,
  kind: NotificationHistoryItem['kind'],
  cursor: string | null,
  signal: AbortSignal,
) {
  const login = captureLogin(signal);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, 8000);
  try {
    const page = await fetchPage(
      transport,
      kind,
      cursor,
      controller.signal,
      login.token,
    );
    login.check();
    if (controller.signal.aborted)
      throw new NotificationHistoryError('unavailable');
    return page;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

export function createGatewayNotificationHistoryAdapter({
  apiBaseUrl,
  fetch: fetcher = globalThis.fetch,
}: {
  apiBaseUrl: string;
  fetch?: typeof fetch;
}): NotificationHistoryAdapter {
  const transport = { root: apiBaseUrl.replace(/\/$/, ''), fetcher };
  return {
    readMentions: (cursor, signal) =>
      read(transport, 'mention', cursor, signal),
    readDirect: (cursor, signal) => read(transport, 'direct', cursor, signal),
  };
}
