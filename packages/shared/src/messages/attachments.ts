/** Communications attachment metadata and validation shared by both clients.
 * References are private Gateway paths, never provider URLs. Missing legacy
 * fields normalize to empty lists; malformed new fields fail the entire row.
 */
export const MAX_MESSAGE_ATTACHMENTS = 5;
export const MAX_MESSAGE_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MESSAGE_ATTACHMENT_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
] as const;
export type MessageAttachmentType = (typeof MESSAGE_ATTACHMENT_TYPES)[number];
export type MessageAttachment = Readonly<{
  id: string;
  filename: string;
  content_type: MessageAttachmentType;
  size: number;
  url: string;
}>;
export type AttachmentDestination =
  | Readonly<{ channel_id: string; recipient_id?: never }>
  | Readonly<{ recipient_id: string; channel_id?: never }>;
export type AttachmentReservation = AttachmentDestination &
  Readonly<{
    id: string;
    client_message_id: string;
    filename: string;
    content_type: MessageAttachmentType;
    size: number;
    sha256: string;
  }>;
/** Immutable command input returned after every upload has completed. */
export type AttachmentMessageInput = Readonly<{
  clientMessageId: string;
  content: string;
  attachmentIds: readonly string[];
}>;
export type MessageAttachmentsAdapter = Readonly<{
  reserve(
    input: AttachmentReservation,
    signal: AbortSignal,
  ): Promise<MessageAttachment>;
  upload(
    reference: MessageAttachment,
    bytes: Uint8Array,
    signal: AbortSignal,
  ): Promise<MessageAttachment>;
  download(
    reference: MessageAttachment,
    signal: AbortSignal,
  ): Promise<Uint8Array>;
  cancel(id: string, signal: AbortSignal): Promise<void>;
}>;
export class MessageAttachmentError extends Error {
  constructor(
    readonly code:
      | 'invalid'
      | 'too_large'
      | 'not_found'
      | 'session'
      | 'cancelled'
      | 'unavailable'
      | 'busy',
    message?: string,
  ) {
    super(
      message ??
        {
          invalid:
            'El archivo o sus datos no son válidos. Usá JPEG, PNG, WebP o PDF y hasta cinco archivos.',
          too_large: 'Cada archivo puede ocupar hasta 10 MiB.',
          not_found: 'El adjunto ya no está disponible.',
          session: 'Tu sesión cambió. Volvé a iniciar la operación.',
          cancelled: 'La operación fue cancelada.',
          unavailable:
            'No pudimos completar la operación del adjunto. Podés reintentar.',
          busy: 'Esperá a que termine la operación del adjunto.',
        }[code],
    );
    this.name = 'MessageAttachmentError';
  }
}
export const isAttachmentId = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
export const attachmentPath = (id: string) =>
  `/api/v1/messages/attachments/${id}/content`;
export function validAttachmentMetadata(value: {
  filename: unknown;
  content_type: unknown;
  size: unknown;
}): boolean {
  return (
    typeof value.filename === 'string' &&
    [...value.filename].length >= 1 &&
    [...value.filename].length <= 255 &&
    !['.', '..'].includes(value.filename) &&
    [...value.filename].every(
      (character) =>
        character.codePointAt(0)! >= 32 &&
        character.codePointAt(0) !== 127 &&
        character !== '/' &&
        character !== '\\',
    ) &&
    MESSAGE_ATTACHMENT_TYPES.includes(
      value.content_type as MessageAttachmentType,
    ) &&
    Number.isInteger(value.size) &&
    (value.size as number) >= 1 &&
    (value.size as number) <= MAX_MESSAGE_ATTACHMENT_BYTES
  );
}
export function parseMessageAttachments(
  value: unknown,
): readonly MessageAttachment[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_MESSAGE_ATTACHMENTS) return;
  const references: MessageAttachment[] = [];
  for (const item of value) {
    if (
      !item ||
      typeof item !== 'object' ||
      !isAttachmentId(item.id) ||
      !validAttachmentMetadata(item) ||
      item.url !== attachmentPath(item.id) ||
      references.some((reference) => reference.id === item.id)
    )
      return;
    references.push(
      Object.freeze({
        id: item.id,
        filename: item.filename,
        content_type: item.content_type,
        size: item.size,
        url: item.url,
      }),
    );
  }
  return Object.freeze(references);
}
export function validAttachmentIds(value: readonly string[]): boolean {
  return (
    Array.isArray(value) &&
    value.length <= MAX_MESSAGE_ATTACHMENTS &&
    value.every(isAttachmentId) &&
    new Set(value).size === value.length
  );
}
