import type { SessionIdentity } from '../auth/gatewaySessionClient';
import { getActiveSession } from '../auth/activeSession';
import {
  MessageAttachmentError,
  attachmentPath,
  isAttachmentId,
  parseMessageAttachments,
  validAttachmentMetadata,
  type AttachmentReservation,
  type MessageAttachment,
  type MessageAttachmentsAdapter,
} from './attachments';

/** Private binary I/O uses the current bearer only at the configured Gateway.
 * Requests never follow redirects or retain cache entries. A bounded deadline
 * includes reading the response, and login replacement invalidates late results
 * even on platforms whose fetch does not honor AbortSignal. No operation retries
 * automatically: upload recovery must reuse the caller's immutable reservation.
 */
class GatewayMessageAttachments implements MessageAttachmentsAdapter {
  constructor(
    private base: string,
    private fetcher: typeof fetch,
  ) {}
  private root = '/api/v1/messages/attachments';
  private async request<T>(
    path: string,
    method: string,
    signal: AbortSignal,
    read: (response: Response) => Promise<T>,
    body?: BodyInit,
    contentType?: string,
  ): Promise<T> {
    const session = getActiveSession();
    if (!session) throw new MessageAttachmentError('session');
    if (signal.aborted) throw new MessageAttachmentError('cancelled');
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(
      abort,
      method === 'PUT' || method === 'GET' ? 65_000 : 10_000,
    );
    try {
      const fetcher = this.fetcher;
      const response = await fetcher(new URL(path, this.base).toString(), {
        method,
        signal: controller.signal,
        cache: 'no-store',
        redirect: 'error',
        body,
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          ...(contentType ? { 'Content-Type': contentType } : {}),
        },
      });
      assertStatus(response, method);
      const result = await read(response);
      assertSameAttachmentSession(session.identity);
      if (controller.signal.aborted)
        throw new MessageAttachmentError(
          signal.aborted ? 'cancelled' : 'unavailable',
        );
      return result;
    } catch (error) {
      if (error instanceof MessageAttachmentError) throw error;
      throw new MessageAttachmentError(
        signal.aborted ? 'cancelled' : 'unavailable',
      );
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  }
  reserve(input: AttachmentReservation, signal: AbortSignal) {
    if (
      !isAttachmentId(input.id) ||
      !isAttachmentId(input.client_message_id) ||
      !validAttachmentMetadata(input) ||
      !/^[a-f0-9]{64}$/.test(input.sha256) ||
      [input.channel_id, input.recipient_id].filter(isAttachmentId).length !==
        1 ||
      (input.channel_id !== undefined && input.recipient_id !== undefined)
    )
      return Promise.reject(new MessageAttachmentError('invalid'));
    return this.request(
      this.root,
      'POST',
      signal,
      (response) => readReference(response, input),
      JSON.stringify(input),
      'application/json',
    );
  }
  upload(reference: MessageAttachment, bytes: Uint8Array, signal: AbortSignal) {
    checkReference(reference);
    if (bytes.byteLength !== reference.size)
      return Promise.reject(new MessageAttachmentError('invalid'));
    return this.request(
      reference.url,
      'PUT',
      signal,
      (response) => readReference(response, reference),
      Uint8Array.from(bytes).buffer,
      reference.content_type,
    );
  }
  download(reference: MessageAttachment, signal: AbortSignal) {
    checkReference(reference);
    return this.request(reference.url, 'GET', signal, async (response) => {
      if (
        response.headers.get('content-type')?.split(';')[0].trim() !==
        reference.content_type
      )
        throw new MessageAttachmentError('unavailable');
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength !== reference.size)
        throw new MessageAttachmentError('unavailable');
      return bytes;
    });
  }
  cancel(id: string, signal: AbortSignal) {
    if (!isAttachmentId(id))
      return Promise.reject(new MessageAttachmentError('invalid'));
    return this.request(
      `${this.root}/${id}`,
      'DELETE',
      signal,
      async () => undefined,
    );
  }
}

export function createGatewayMessageAttachments(
  base: string,
  fetcher: typeof fetch = globalThis.fetch,
): MessageAttachmentsAdapter {
  return new GatewayMessageAttachments(base, fetcher);
}

function assertStatus(response: Response, method: string) {
  if (response.status === ({ POST: 201, DELETE: 204 }[method] ?? 200)) return;
  throw new MessageAttachmentError(
    response.status === 401
      ? 'session'
      : response.status === 404
        ? 'not_found'
        : response.status === 413
          ? 'too_large'
          : response.status === 422
            ? 'invalid'
            : 'unavailable',
  );
}
function checkReference(reference: MessageAttachment) {
  if (!parseMessageAttachments([reference]))
    throw new MessageAttachmentError('invalid');
}
async function readReference(
  response: Response,
  expected: Omit<MessageAttachment, 'url'>,
): Promise<MessageAttachment> {
  const parsed = parseMessageAttachments([await response.json()])?.[0];
  if (
    !parsed ||
    parsed.id !== expected.id ||
    parsed.filename !== expected.filename ||
    parsed.content_type !== expected.content_type ||
    parsed.size !== expected.size ||
    parsed.url !== attachmentPath(expected.id)
  )
    throw new MessageAttachmentError('unavailable');
  return parsed;
}

/** A request begun by one login cannot release private bytes to a later login. */
function assertSameAttachmentSession(identity: SessionIdentity) {
  const current = getActiveSession()?.identity;
  if (
    current?.sessionId !== identity.sessionId ||
    current?.userId !== identity.userId
  )
    throw new MessageAttachmentError('session');
}
