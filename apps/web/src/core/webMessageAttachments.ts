import {
  MAX_MESSAGE_ATTACHMENT_BYTES,
  MessageAttachmentError,
  validAttachmentMetadata,
  type MessageAttachmentFile,
  type MessageAttachmentType,
} from '@discordia/shared';

/** Read the original selected file, never the preview or a recompressed image.
 * Browser SHA-256 requires the same secure context as the existing UUID-based
 * messaging flow. Cancellation prevents a late read/hash from creating a draft.
 */
export async function prepareWebMessageAttachment(
  file: File,
  signal: AbortSignal,
): Promise<MessageAttachmentFile> {
  if (signal.aborted) throw new MessageAttachmentError('cancelled');
  if (file.size > MAX_MESSAGE_ATTACHMENT_BYTES)
    throw new MessageAttachmentError('too_large');
  if (
    !validAttachmentMetadata({
      filename: file.name,
      content_type: file.type,
      size: file.size,
    })
  )
    throw new MessageAttachmentError('invalid');
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    if (signal.aborted) throw new MessageAttachmentError('cancelled');
    return {
      filename: file.name,
      contentType: file.type as MessageAttachmentType,
      bytes,
      sha256: Array.from(new Uint8Array(hash), (byte) =>
        byte.toString(16).padStart(2, '0'),
      ).join(''),
    };
  } catch (error) {
    if (error instanceof MessageAttachmentError) throw error;
    throw new MessageAttachmentError(
      signal.aborted ? 'cancelled' : 'unavailable',
    );
  }
}
