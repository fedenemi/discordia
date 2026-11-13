import {
  MAX_MESSAGE_ATTACHMENT_BYTES,
  MessageAttachmentError,
  validAttachmentMetadata,
  type MessageAttachmentFile,
  type MessageAttachmentType,
} from '@discordia/shared';

let nativeUUID: (() => string) | undefined;
export function mobileAttachmentId() {
  if (!nativeUUID) throw new MessageAttachmentError('unavailable');
  return nativeUUID();
}
function attachmentContentType(bytes: Uint8Array): MessageAttachmentType | undefined {
  const header = String.fromCharCode(...bytes.subarray(0, 12));
  if (header.startsWith('%PDF-')) return 'application/pdf';
  if (header.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (header.startsWith('RIFF') && header.slice(8) === 'WEBP') return 'image/webp';
}

/** Android document providers may omit or mislabel the media type. Read the
 * granted document URI without modifying it, then let Communications validate
 * the complete contents. Do not rely on metadata-only existence checks: some
 * providers can open a document without reporting it as an ordinary file.
 */
export async function prepareMobileMessageAttachment(
  uri: string,
  filename: string,
  signal: AbortSignal,
): Promise<MessageAttachmentFile> {
  if (signal.aborted) throw new MessageAttachmentError('cancelled');
  try {
    const { File, FileMode } = await import('expo-file-system');
    const { digest, CryptoDigestAlgorithm, randomUUID } = await import('expo-crypto');
    nativeUUID = randomUUID;
    const file = new File(uri);
    const size = file.size;
    if (size > MAX_MESSAGE_ATTACHMENT_BYTES)
      throw new MessageAttachmentError('too_large');
    let handle: ReturnType<typeof file.open>;
    try {
      handle = file.open(FileMode.ReadOnly);
    } catch {
      throw new MessageAttachmentError(
        'invalid',
        'No pudimos acceder al archivo elegido. Intentá seleccionarlo de nuevo.',
      );
    }
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = handle.readBytes(MAX_MESSAGE_ATTACHMENT_BYTES + 1);
    } finally {
      handle.close();
    }
    if (bytes.byteLength > MAX_MESSAGE_ATTACHMENT_BYTES)
      throw new MessageAttachmentError('too_large');
    if (!bytes.byteLength)
      throw new MessageAttachmentError(
        'invalid',
        'El archivo elegido está vacío o no se pudo leer. Intentá seleccionarlo de nuevo.',
      );
    const contentType = attachmentContentType(bytes);
    if (!contentType)
      throw new MessageAttachmentError(
        'invalid',
        'No pudimos reconocer el contenido. Elegí una imagen JPEG, PNG, WebP o un PDF.',
      );
    if (
      !validAttachmentMetadata({
        filename,
        content_type: contentType,
        size: bytes.byteLength,
      })
    )
      throw new MessageAttachmentError(
        'invalid',
        'El nombre del archivo no es válido. Probá renombrarlo y seleccionarlo de nuevo.',
      );
    if (signal.aborted) throw new MessageAttachmentError('cancelled');
    const hash = await digest(CryptoDigestAlgorithm.SHA256, bytes);
    if (signal.aborted) throw new MessageAttachmentError('cancelled');
    return {
      filename,
      contentType,
      bytes,
      sha256: Array.from(new Uint8Array(hash), byte =>
        byte.toString(16).padStart(2, '0'),
      ).join(''),
    };
  } catch (error) {
    if (error instanceof MessageAttachmentError) throw error;
    throw new MessageAttachmentError(signal.aborted ? 'cancelled' : 'unavailable');
  }
}
