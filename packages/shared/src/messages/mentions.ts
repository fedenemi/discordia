/** Shared mention grammar. Tokens alone never prove authorization: only the
 * Communications-approved target list may produce highlighted segments.
 */
export type MentionTarget =
  | Readonly<{ kind: 'user' | 'role'; targetId: string }>
  | Readonly<{ kind: 'everyone' }>;
export const MENTION_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const uuidSource =
  '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

export function mentionKey(target: MentionTarget): string {
  return target.kind === 'everyone'
    ? 'everyone'
    : `${target.kind}:${target.targetId}`;
}
export function mentionToken(target: MentionTarget): string {
  return target.kind === 'everyone'
    ? '@everyone'
    : `<@${target.kind === 'role' ? '&' : ''}${target.targetId}>`;
}

/** Python's Unicode word boundary includes letters/numbers and underscore.
 * Explicit Unicode categories preserve the provider's email/repeated-@ guards
 * where JavaScript's ASCII-only \w and \b would recognize different tokens.
 */
export function mentionOccurrences(content: string) {
  const pattern = new RegExp(
    `<@(${uuidSource})>|<@&(${uuidSource})>|@everyone`,
    'gu',
  );
  const occurrences: { start: number; end: number; target: MentionTarget }[] =
    [];
  for (const match of content.matchAll(pattern)) {
    const start = match.index;
    const end = start + match[0].length;
    if (match[0] === '@everyone') {
      const before = Array.from(content.slice(0, start)).at(-1) ?? '';
      const after = content.slice(end);
      if (
        /[\p{L}\p{N}_@]/u.test(before) ||
        /^[\p{L}\p{N}_]/u.test(after) ||
        /^\.[a-z]/i.test(after)
      )
        continue;
    }
    occurrences.push({
      start,
      end,
      target: match[1]
        ? { kind: 'user', targetId: match[1] }
        : match[2]
          ? { kind: 'role', targetId: match[2] }
          : { kind: 'everyone' },
    });
  }
  return occurrences;
}

/** Undefined is a legacy row; malformed or duplicate authority fails the row. */
export function parseMessageMentions(
  value: unknown,
): readonly MentionTarget[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20) return undefined;
  const result: MentionTarget[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') return undefined;
    let target: MentionTarget;
    if (
      item.kind === 'everyone' &&
      (item.target_id === null || item.target_id === undefined)
    ) {
      target = { kind: 'everyone' };
    } else if (
      (item.kind === 'user' || item.kind === 'role') &&
      typeof item.target_id === 'string' &&
      MENTION_UUID.test(item.target_id)
    ) {
      target = { kind: item.kind, targetId: item.target_id };
    } else return undefined;
    if (result.some((previous) => mentionKey(previous) === mentionKey(target)))
      return undefined;
    result.push(target);
  }
  return result;
}

export type MentionSegment =
  | Readonly<{ kind: 'text'; text: string }>
  | Readonly<{ kind: 'mention'; text: string; target: MentionTarget }>;

/** Names are optional metadata keyed by mentionKey; UUIDs remain stable fallbacks.
 * Edits/deletions use the current approved list, so removed targets lose formatting
 * and newly typed tokens never synthesize an approval or notification.
 */
export function messageMentionSegments(
  message: Readonly<{
    content: string | null;
    mentions?: readonly MentionTarget[];
  }>,
  names: ReadonlyMap<string, string> = new Map(),
): readonly MentionSegment[] {
  if (message.content === null) return [];
  const content = message.content;
  const approved = new Set((message.mentions ?? []).map(mentionKey));
  const segments: MentionSegment[] = [];
  let cursor = 0;
  for (const occurrence of mentionOccurrences(content)) {
    if (!approved.has(mentionKey(occurrence.target))) continue;
    if (occurrence.start > cursor)
      segments.push({
        kind: 'text',
        text: content.slice(cursor, occurrence.start),
      });
    const target = occurrence.target;
    const label =
      target.kind === 'everyone'
        ? 'everyone'
        : (names.get(mentionKey(target)) ?? target.targetId);
    segments.push({ kind: 'mention', text: `@${label}`, target });
    cursor = occurrence.end;
  }
  if (cursor < content.length)
    segments.push({ kind: 'text', text: content.slice(cursor) });
  return segments;
}
