import { MENTION_UUID, mentionKey, type MentionTarget } from './mentions';

export type MentionOptionKind = 'user' | 'role';
export type MentionOption =
  | Readonly<{ kind: 'user'; targetId: string }>
  | Readonly<{ kind: 'role'; targetId: string; name: string }>;
export type MentionOptionPage = Readonly<{
  options: readonly MentionOption[];
  nextCursor: string | null;
  canMentionEveryone: boolean;
}>;
export type MentionOptionsRequest = Readonly<{
  serverId: string;
  channelId: string;
  kind: MentionOptionKind;
  limit?: number;
  cursor?: string;
  signal: AbortSignal;
}>;
export type MentionOptionsReader = (
  request: MentionOptionsRequest,
) => Promise<MentionOptionPage>;
export class MentionOptionsError extends Error {
  constructor(
    readonly code:
      | 'invalid'
      | 'session_expired'
      | 'forbidden'
      | 'unavailable'
      | 'unexpected_response',
  ) {
    super(
      code === 'session_expired'
        ? 'La sesión necesita renovarse.'
        : 'No pudimos cargar las opciones de menciones. Podés reintentar.',
    );
  }
}

/** Unknown additive fields are ignored; minimal identity, bounds and kind must
 * match the requested page. An everyone option comes only from the separate hint.
 */
export function parseMentionOptions(
  value: unknown,
  request: MentionOptionsRequest,
): MentionOptionPage {
  const invalid = (): never => {
    throw new MentionOptionsError('unexpected_response');
  };
  if (!value || typeof value !== 'object') return invalid();
  const page = value as Record<string, unknown>;
  if (
    !Array.isArray(page.options) ||
    page.options.length > (request.limit ?? 50) ||
    typeof page.can_mention_everyone !== 'boolean' ||
    (page.next_cursor !== null &&
      (typeof page.next_cursor !== 'string' ||
        !page.next_cursor.length ||
        page.next_cursor.length > 1024 ||
        page.next_cursor === request.cursor))
  )
    return invalid();
  const options: MentionOption[] = [];
  for (const item of page.options) {
    if (
      !item ||
      typeof item !== 'object' ||
      item.kind !== request.kind ||
      typeof item.target_id !== 'string' ||
      !MENTION_UUID.test(item.target_id)
    )
      return invalid();
    if (
      item.kind === 'role' &&
      (typeof item.name !== 'string' ||
        !item.name.trim() ||
        item.name.length > 100)
    )
      return invalid();
    const option: MentionOption =
      item.kind === 'user'
        ? { kind: 'user', targetId: item.target_id }
        : { kind: 'role', targetId: item.target_id, name: item.name };
    if (options.some((previous) => mentionKey(previous) === mentionKey(option)))
      return invalid();
    options.push(option);
  }
  if (
    (page.next_cursor !== null && options.length === 0) ||
    (request.kind === 'role' &&
      !page.can_mention_everyone &&
      (options.length > 0 || page.next_cursor !== null))
  )
    return invalid();
  return {
    options,
    nextCursor: page.next_cursor as string | null,
    canMentionEveryone: page.can_mention_everyone,
  };
}

export function mentionOptionLabel(
  option: MentionTarget,
  names: ReadonlyMap<string, string>,
  roles: readonly MentionOption[] = [],
): string {
  if (option.kind === 'everyone') return 'everyone';
  const role = roles.find(
    (candidate) =>
      candidate.kind === 'role' && candidate.targetId === option.targetId,
  );
  return option.kind === 'user'
    ? (names.get(option.targetId) ?? option.targetId)
    : role?.kind === 'role'
      ? role.name
      : option.targetId;
}
