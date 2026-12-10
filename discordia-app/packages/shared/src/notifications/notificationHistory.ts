/** Recent creation metadata stays in memory; each owner authorizes its own source pages. */
export const NOTIFICATION_HISTORY_DAYS = 30;
type HistoryBase = Readonly<{
  id: string;
  sequence: string;
  createdAt: string;
}>;
export type NotificationHistoryItem = HistoryBase &
  (
    | Readonly<{ kind: 'mention'; serverId: string; channelId: string }>
    | Readonly<{ kind: 'direct'; conversationId: string; authorId: string }>
  );
export type NotificationHistorySourcePage = Readonly<{
  items: readonly NotificationHistoryItem[];
  nextCursor: string | null;
  lookbackDays: number;
}>;
export type NotificationHistoryAdapter = Readonly<{
  readMentions: (
    cursor: string | null,
    signal: AbortSignal,
  ) => Promise<NotificationHistorySourcePage>;
  readDirect: (
    cursor: string | null,
    signal: AbortSignal,
  ) => Promise<NotificationHistorySourcePage>;
}>;
export class NotificationHistoryError extends Error {
  constructor(
    public readonly code:
      | 'unavailable'
      | 'unexpected_response'
      | 'session_unavailable'
      | 'cursor_expired',
  ) {
    super('Notification history unavailable');
  }
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const invalid = () => new NotificationHistoryError('unexpected_response');
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const id = (value: unknown): value is string =>
  typeof value === 'string' && uuid.test(value);

/** Preserve microsecond order across PostgreSQL and millisecond MongoDB wire timestamps. */
export function compareHistoryItems(
  a: NotificationHistoryItem,
  b: NotificationHistoryItem,
): number {
  const key = (raw: string) =>
    `${raw.slice(0, 19)}.${raw.slice(19, -1).replace(/^\./, '').padEnd(9, '0')}Z`;
  const left = key(a.createdAt),
    right = key(b.createdAt);
  if (left !== right) return left > right ? -1 : 1;
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
  return a.id === b.id ? 0 : a.id > b.id ? -1 : 1;
}

function parseItem(
  value: unknown,
  kind: NotificationHistoryItem['kind'],
): NotificationHistoryItem {
  if (
    !record(value) ||
    !id(value.id) ||
    typeof value.sequence !== 'string' ||
    !/^[1-9][0-9]{0,18}$/.test(value.sequence) ||
    BigInt(value.sequence) > 9223372036854775807n ||
    typeof value.created_at !== 'string' ||
    !timestamp.test(value.created_at)
  )
    throw invalid();
  const parsed = new Date(value.created_at);
  if (
    !Number.isFinite(parsed.valueOf()) ||
    parsed.toISOString().slice(0, 19) !== value.created_at.slice(0, 19)
  )
    throw invalid();
  const base = {
    id: value.id,
    sequence: value.sequence,
    createdAt: value.created_at,
  };
  if (kind === 'mention') {
    if (!id(value.server_id) || !id(value.channel_id)) throw invalid();
    return {
      ...base,
      kind,
      serverId: value.server_id,
      channelId: value.channel_id,
    };
  }
  if (!id(value.conversation_id) || !id(value.author_id)) throw invalid();
  return {
    ...base,
    kind,
    conversationId: value.conversation_id,
    authorId: value.author_id,
  };
}

/** Empty filtered mention pages may continue; a DM cursor always anchors its last returned row. */
export function parseHistoryPage(
  value: unknown,
  kind: NotificationHistoryItem['kind'],
): NotificationHistorySourcePage {
  if (
    !record(value) ||
    !Array.isArray(value.items) ||
    value.items.length > 25 ||
    value.lookback_days !== NOTIFICATION_HISTORY_DAYS ||
    (value.next_cursor !== null && !id(value.next_cursor))
  )
    throw invalid();
  const items = value.items.map((item) => parseItem(item, kind));
  if (
    new Set(items.map((item) => item.id)).size !== items.length ||
    items.some(
      (item, index) =>
        index > 0 && compareHistoryItems(items[index - 1], item) >= 0,
    )
  )
    throw invalid();
  if (
    kind === 'direct' &&
    value.next_cursor !== null &&
    value.next_cursor !== items.at(-1)?.id
  )
    throw invalid();
  return {
    items,
    nextCursor: value.next_cursor as string | null,
    lookbackDays: NOTIFICATION_HISTORY_DAYS,
  };
}

type Source = {
  items: NotificationHistoryItem[];
  cursor: string | null;
  more: boolean;
  last: NotificationHistoryItem | null;
};
export type NotificationHistoryPaging = Record<
  NotificationHistoryItem['kind'],
  Source
>;
const fresh = (): Source => ({
  items: [],
  cursor: null,
  more: true,
  last: null,
});
const copy = (source: Source): Source => ({
  ...source,
  items: [...source.items],
});
function assertActive(signal: AbortSignal) {
  if (signal.aborted) throw new NotificationHistoryError('unavailable');
}

/** Refill only an empty head, with a finite per-action budget even for hidden mention pages. */
async function refill(
  source: Source,
  kind: NotificationHistoryItem['kind'],
  adapter: NotificationHistoryAdapter,
  signal: AbortSignal,
  reads: Record<NotificationHistoryItem['kind'], number>,
): Promise<boolean> {
  while (!source.items.length && source.more) {
    assertActive(signal);
    if (reads[kind] >= 3) return false;
    reads[kind]++;
    const page = await (
      kind === 'mention' ? adapter.readMentions : adapter.readDirect
    )(source.cursor, signal);
    assertActive(signal);
    if (
      page.lookbackDays !== NOTIFICATION_HISTORY_DAYS ||
      page.items.some((item) => item.kind !== kind) ||
      (page.nextCursor !== null && page.nextCursor === source.cursor) ||
      (source.last &&
        page.items[0] &&
        compareHistoryItems(source.last, page.items[0]) >= 0)
    )
      throw invalid();
    source.items = [...page.items];
    source.cursor = page.nextCursor;
    source.more = page.nextCursor !== null;
    source.last = page.items.at(-1) ?? source.last;
  }
  return true;
}

/**
 * Merge two owner streams into a replacement window of at most25 rows. Never emit an older head
 * while another source's next head is unknown. Source buffers and cursors are copied so a partial
 * failure cannot consume a page; callers commit this result only for their still-current login.
 */
export async function readHistoryWindow(
  adapter: NotificationHistoryAdapter,
  previous: NotificationHistoryPaging | null,
  signal: AbortSignal,
) {
  const paging = previous
    ? { mention: copy(previous.mention), direct: copy(previous.direct) }
    : { mention: fresh(), direct: fresh() };
  const reads = { mention: 0, direct: 0 };
  const items: NotificationHistoryItem[] = [];
  while (items.length < 25) {
    assertActive(signal);
    const ready = await Promise.all([
      refill(paging.mention, 'mention', adapter, signal, reads),
      refill(paging.direct, 'direct', adapter, signal, reads),
    ]);
    if (ready.some((value) => !value)) break;
    const a = paging.mention.items[0],
      b = paging.direct.items[0];
    if (!a && !b) break;
    const source =
      !b || (a && compareHistoryItems(a, b) < 0)
        ? paging.mention
        : paging.direct;
    items.push(source.items.shift()!);
  }
  return {
    items,
    paging,
    hasMore: Object.values(paging).some(
      (source) => source.more || source.items.length > 0,
    ),
  };
}
