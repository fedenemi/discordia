import type { CustomEmoji } from '../servers/customEmojis';

/** Message-text grammar for a custom emoji: `<:name:uuid>`.
 * The `<:` prefix cannot overlap mention tokens (`<@uuid>`, `<@&uuid>`). The UUID
 * is identity; the name is a readable fallback captured when the token was written.
 */
const TOKEN =
  /<:([A-Za-z0-9_]{2,32}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>/g;

export type CustomEmojiTextSegment =
  | Readonly<{ kind: 'text'; text: string }>
  | Readonly<{ kind: 'emoji'; text: string; emoji: CustomEmoji }>;

export function customEmojiToken(emoji: Pick<CustomEmoji, 'id' | 'name'>) {
  return `<:${emoji.name}:${emoji.id}>`;
}

/** Index the current server catalog for rendering lookups. */
export function customEmojiLookup(
  emojis: readonly CustomEmoji[] = [],
): ReadonlyMap<string, CustomEmoji> {
  return new Map(emojis.map((emoji) => [emoji.id, emoji]));
}

/**
 * Split text into plain and image segments. Only ids present in the current
 * server's catalog become images; every other well-formed token (deleted emoji,
 * another server's emoji) is shown as `:name:` so history stays readable and
 * unaltered. Adjacent plain text is merged so platforms render fewer nodes.
 */
export function customEmojiSegments(
  text: string,
  catalog: ReadonlyMap<string, CustomEmoji>,
): readonly CustomEmojiTextSegment[] {
  const segments: CustomEmojiTextSegment[] = [];
  const pushText = (value: string) => {
    if (!value) return;
    const last = segments.at(-1);
    if (last?.kind === 'text')
      segments[segments.length - 1] = { kind: 'text', text: last.text + value };
    else segments.push({ kind: 'text', text: value });
  };
  let cursor = 0;
  for (const match of text.matchAll(TOKEN)) {
    pushText(text.slice(cursor, match.index));
    const emoji = catalog.get(match[2]);
    if (emoji) segments.push({ kind: 'emoji', text: `:${emoji.name}:`, emoji });
    else pushText(`:${match[1]}:`);
    cursor = match.index + match[0].length;
  }
  pushText(text.slice(cursor));
  return segments;
}

/** Insert a token at the composer selection and return the caret after it. */
export function insertCustomEmojiToken(
  text: string,
  start: number,
  end: number,
  emoji: Pick<CustomEmoji, 'id' | 'name'>,
): Readonly<{ text: string; cursor: number }> {
  const from = Math.max(0, Math.min(start, end, text.length));
  const to = Math.min(text.length, Math.max(start, end, from));
  const token = customEmojiToken(emoji);
  return {
    text: text.slice(0, from) + token + text.slice(to),
    cursor: from + token.length,
  };
}
