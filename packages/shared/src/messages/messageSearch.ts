import type { MessageAttachment } from './attachments';
export type MessageSearchCriteria = Readonly<{
  text?: string;
  authorId?: string;
}>;
export type MessageSearchItem = Readonly<{
  id: string;
  serverId: string;
  channelId: string;
  authorId: string;
  content: string;
  attachments?: readonly MessageAttachment[];
  createdAt: string;
  editedAt: string | null;
  revision: number;
  sequence: number;
}>;
export type MessageSearchPage = Readonly<{
  items: readonly MessageSearchItem[];
  nextCursor: string | null;
}>;
export type MessageSearchRequest = MessageSearchCriteria &
  Readonly<{
    serverId: string;
    cursor?: string;
    limit?: number;
    signal: AbortSignal;
  }>;
export type MessageSearchReader = (
  request: MessageSearchRequest,
) => Promise<MessageSearchPage>;
export type MessageSearchErrorCode =
  'invalid' | 'session_expired' | 'forbidden' | 'unavailable';

const messages: Record<MessageSearchErrorCode, string> = {
  invalid:
    'Revisá los filtros y volvé a buscar. Usá texto de hasta 200 caracteres o un UUID de autor válido.',
  session_expired:
    'Tu sesión necesita renovarse. Recuperá la sesión y volvé a buscar.',
  forbidden: 'Ya no tenés acceso a esta búsqueda.',
  unavailable: 'No pudimos completar la búsqueda. Podés reintentar.',
};

export class MessageSearchError extends Error {
  constructor(public readonly code: MessageSearchErrorCode) {
    super(messages[code]);
    this.name = 'MessageSearchError';
  }
}

export const isSearchUuid = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value);

/** Empty text is omitted, allowing author-only searches. Count Unicode code
 * points like the owning Python contract, rather than UTF-16 code units.
 * Author selection always supplies an account UUID, never a membership UUID.
 */
export function normalizeMessageSearch(
  text: string,
  authorId: string,
): MessageSearchCriteria {
  const q = text.trim();
  const author = authorId.trim().toLowerCase();
  if (
    (!q && !author) ||
    [...q].length > 200 ||
    (author && !isSearchUuid(author))
  )
    throw new MessageSearchError('invalid');
  return { ...(q ? { text: q } : {}), ...(author ? { authorId: author } : {}) };
}
