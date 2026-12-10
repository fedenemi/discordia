import { validateChannelMessage } from './channelMessages';
import {
  mentionKey,
  mentionOccurrences,
  mentionToken,
  type MentionTarget,
} from './mentions';

export type MentionReference = Readonly<{
  start: number;
  end: number;
  target: MentionTarget;
}>;
export type MentionDraft = Readonly<{
  text: string;
  /** Native and DOM selections both use UTF-16 offsets, not code-point counts. */
  cursor: number;
  references: readonly MentionReference[];
}>;
export const emptyMentionDraft = (): MentionDraft => ({
  text: '',
  cursor: 0,
  references: [],
});

/** Replace one UTF-16 range. Editing inside a reference demotes it to ordinary
 * visible text; insertions exactly at its edges preserve it. Later references
 * shift by the exact UTF-16 delta, including surrogate pairs and combining marks.
 */
export function replaceMentionText(
  draft: MentionDraft,
  start: number,
  end: number,
  text: string,
): MentionDraft {
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end < start ||
    end > draft.text.length
  )
    throw new RangeError('Invalid selection');
  const delta = text.length - (end - start);
  const references = draft.references.flatMap((reference) => {
    if (reference.end <= start) return [reference];
    if (reference.start >= end)
      return [
        {
          ...reference,
          start: reference.start + delta,
          end: reference.end + delta,
        },
      ];
    return [];
  });
  return {
    text: draft.text.slice(0, start) + text + draft.text.slice(end),
    cursor: start + text.length,
    references,
  };
}

/** Adapt platform full-text callbacks to one contiguous edit without diffing
 * individual code points; selection remains in the platform's UTF-16 units.
 */
export function updateMentionText(
  draft: MentionDraft,
  text: string,
  cursor = text.length,
): MentionDraft {
  if (text === draft.text)
    return { ...draft, cursor: Math.max(0, Math.min(text.length, cursor)) };
  let start = 0;
  while (
    start < draft.text.length &&
    start < text.length &&
    draft.text[start] === text[start]
  )
    start++;
  let end = draft.text.length;
  let nextEnd = text.length;
  while (
    end > start &&
    nextEnd > start &&
    draft.text[end - 1] === text[nextEnd - 1]
  ) {
    end--;
    nextEnd--;
  }
  const next = replaceMentionText(
    draft,
    start,
    end,
    text.slice(start, nextEnd),
  );
  return { ...next, cursor: Math.max(0, Math.min(text.length, cursor)) };
}

export function selectMention(
  draft: MentionDraft,
  target: MentionTarget,
  label: string,
  start = draft.cursor,
  end = draft.cursor,
): MentionDraft {
  const visible =
    target.kind === 'everyone' ? '@everyone' : `@${label || target.targetId}`;
  const next = replaceMentionText(draft, start, end, visible);
  return {
    ...next,
    references: [
      ...next.references,
      { start, end: start + visible.length, target },
    ].sort((a, b) => a.start - b.start),
  };
}

/** Serialize only still-intact selected references. Typed raw tokens are left
 * intact for Communications to authorize, and must participate in its limits.
 */
export function serializeMentionDraft(draft: MentionDraft): string {
  let text = draft.text;
  for (const reference of [...draft.references].sort(
    (a, b) => b.start - a.start,
  )) {
    text =
      text.slice(0, reference.start) +
      mentionToken(reference.target) +
      text.slice(reference.end);
  }
  return text;
}

export function validateMentionContent(
  content: string,
  attachmentCount = 0,
): string | undefined {
  const invalid = validateChannelMessage(content, attachmentCount);
  if (invalid) return invalid;
  if (
    new Set(mentionOccurrences(content).map(({ target }) => mentionKey(target)))
      .size > 20
  )
    return 'El mensaje puede mencionar hasta 20 destinos distintos.';
  return undefined;
}

export type MentionTrigger = Readonly<{
  start: number;
  end: number;
  query: string;
}>;

export function detectMentionTrigger(
  text: string,
  cursor: number,
): MentionTrigger | null {
  if (cursor < 0 || cursor > text.length) return null;
  const before = text.slice(0, cursor);
  const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (!match) return null;
  const atIndex = match.index + (match[0].startsWith('@') ? 0 : 1);
  return {
    start: atIndex,
    end: cursor,
    query: match[1],
  };
}
