import { vi } from 'vitest';
import {
  attachmentPath,
  type AttachmentReservation,
  type MessageAttachment,
  type MessageAttachmentsAdapter,
} from './attachments';
import type { MessageAttachmentFile } from './attachmentUpload';
export const attachmentId = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const attachment: MessageAttachment = {
  id: attachmentId(9),
  filename: 'notes.pdf',
  content_type: 'application/pdf',
  size: 3,
  url: attachmentPath(attachmentId(9)),
};
export const attachmentFile: MessageAttachmentFile = {
  filename: attachment.filename,
  contentType: attachment.content_type,
  bytes: new Uint8Array([1, 2, 3]),
  sha256: 'a'.repeat(64),
};
export function attachmentAdapter() {
  return {
    reserve: vi.fn(
      async (input: AttachmentReservation, _signal?: AbortSignal) => ({
        id: input.id,
        filename: input.filename,
        content_type: input.content_type,
        size: input.size,
        url: attachmentPath(input.id),
      }),
    ),
    upload: vi.fn(
      async (
        reference: MessageAttachment,
        _bytes?: Uint8Array,
        _signal?: AbortSignal,
      ) => reference,
    ),
    download: vi.fn(async () => Uint8Array.from(attachmentFile.bytes)),
    cancel: vi.fn(async (_id?: string, _signal?: AbortSignal) => undefined),
  } satisfies MessageAttachmentsAdapter;
}
