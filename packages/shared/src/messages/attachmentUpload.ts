import { getActiveSession } from '../auth/activeSession';
import { validateChannelMessage } from './channelMessages';
import {
  MAX_MESSAGE_ATTACHMENTS,
  MAX_MESSAGE_ATTACHMENT_BYTES,
  MessageAttachmentError,
  isAttachmentId,
  validAttachmentMetadata,
  type AttachmentDestination,
  type AttachmentMessageInput,
  type AttachmentReservation,
  type MessageAttachment,
  type MessageAttachmentsAdapter,
  type MessageAttachmentType,
} from './attachments';

/** Platforms provide original bytes and SHA-256; Shared never reads native URIs,
 * opens a chooser, transforms images or persists a private draft. */
export type MessageAttachmentFile = Readonly<{
  filename: string;
  contentType: MessageAttachmentType;
  bytes: Uint8Array;
  sha256: string;
}>;
export type AttachmentUploadState =
  | 'selected'
  | 'uploading'
  | 'failed'
  | 'ready'
  | 'submitted'
  | 'confirmed'
  | 'cancelled';
export type AttachmentUploadSnapshot = Readonly<{
  state: AttachmentUploadState;
  busy: boolean;
  error?: MessageAttachmentError['code'];
  files: readonly Readonly<{ id: string; filename: string; ready: boolean }>[];
}>;
type FileAttempt = {
  bytes: Uint8Array;
  reservation: AttachmentReservation;
  reference?: MessageAttachment;
  ready: boolean;
};

/** One immutable message attempt, including all file reservations, survives retries.
 * Uploads run sequentially and completed files are reused. Once a message command
 * may have crossed the socket, cancellation is forbidden: a lost ACK can still
 * represent a committed message. Callers reconcile it and retry this same object,
 * never replace its IDs or mutate its text. The future view owns route disposal
 * and calls cancel only for drafts which have not been submitted.
 */
export class MessageAttachmentUpload {
  readonly clientMessageId: string;
  readonly destination: AttachmentDestination;
  readonly content: string;
  private files: FileAttempt[];
  private identity = getActiveSession()?.identity;
  private busy = false;
  private state: AttachmentUploadState = 'selected';
  private failure?: MessageAttachmentError['code'];
  private listeners = new Set<() => void>();
  private snapshot!: AttachmentUploadSnapshot;
  constructor(
    private adapter: MessageAttachmentsAdapter,
    destination: AttachmentDestination,
    content: string,
    files: readonly MessageAttachmentFile[],
    createId: () => string = () => globalThis.crypto.randomUUID(),
  ) {
    this.destination = Object.freeze({ ...destination });
    this.content = content.trim() ? content : '';
    this.clientMessageId = createId();
    if (
      !isAttachmentId(this.clientMessageId) ||
      [destination.channel_id, destination.recipient_id].filter(isAttachmentId)
        .length !== 1 ||
      (destination.channel_id !== undefined &&
        destination.recipient_id !== undefined) ||
      files.length < 1 ||
      files.length > MAX_MESSAGE_ATTACHMENTS ||
      validateChannelMessage(content, files.length)
    )
      throw new MessageAttachmentError('invalid');
    this.files = files.map((file) => this.fileAttempt(file, createId()));
    if (
      new Set(this.files.map((file) => file.reservation.id)).size !==
      files.length
    )
      throw new MessageAttachmentError('invalid');
    this.publish();
  }
  private fileAttempt(file: MessageAttachmentFile, id: string): FileAttempt {
    const size = file.bytes.byteLength;
    if (size > MAX_MESSAGE_ATTACHMENT_BYTES)
      throw new MessageAttachmentError('too_large');
    if (
      !isAttachmentId(id) ||
      !/^[a-f0-9]{64}$/.test(file.sha256) ||
      !validAttachmentMetadata({
        filename: file.filename,
        content_type: file.contentType,
        size,
      })
    )
      throw new MessageAttachmentError('invalid');
    return {
      bytes: Uint8Array.from(file.bytes),
      ready: false,
      reservation: Object.freeze({
        ...this.destination,
        id,
        client_message_id: this.clientMessageId,
        filename: file.filename,
        content_type: file.contentType,
        size,
        sha256: file.sha256,
      }),
    };
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.snapshot;
  private publish() {
    this.snapshot = {
      state: this.state,
      busy: this.busy,
      error: this.failure,
      files: this.files.map((file) => ({
        id: file.reservation.id,
        filename: file.reservation.filename,
        ready: file.ready,
      })),
    };
    this.listeners.forEach((listener) => listener());
  }
  private assertCurrent(signal: AbortSignal) {
    if (signal.aborted) throw new MessageAttachmentError('cancelled');
    const current = getActiveSession()?.identity;
    if (
      !this.identity ||
      current?.sessionId !== this.identity.sessionId ||
      current?.userId !== this.identity.userId
    )
      throw new MessageAttachmentError('session');
    if (this.state === 'cancelled')
      throw new MessageAttachmentError('cancelled');
  }
  /** A failed PUT keeps its reservation; explicit recovery repeats that exact PUT.
   * Abort or login replacement is checked after every awaited boundary as well as
   * before it, preventing late native responses from authorizing a send.
   */
  async prepare(signal: AbortSignal): Promise<AttachmentMessageInput> {
    this.assertCurrent(signal);
    if (this.busy) throw new MessageAttachmentError('busy');
    this.busy = true;
    const submitted = this.state === 'submitted' || this.state === 'confirmed';
    if (!submitted) this.state = 'uploading';
    this.failure = undefined;
    this.publish();
    try {
      for (const file of this.files) await this.prepareFile(file, signal);
      this.assertCurrent(signal);
      if (!submitted) this.state = 'ready';
      return Object.freeze({
        clientMessageId: this.clientMessageId,
        content: this.content,
        attachmentIds: Object.freeze(
          this.files.map((file) => file.reservation.id),
        ),
      });
    } catch (error) {
      this.failure =
        error instanceof MessageAttachmentError ? error.code : 'unavailable';
      if (!submitted) this.state = 'failed';
      throw error instanceof MessageAttachmentError
        ? error
        : new MessageAttachmentError('unavailable');
    } finally {
      this.busy = false;
      this.publish();
    }
  }
  /** Memoize only a confirmed upload; an ambiguous PUT retries the same reference. */
  private async prepareFile(file: FileAttempt, signal: AbortSignal) {
    if (file.ready) return;
    file.reference ??= await this.adapter.reserve(file.reservation, signal);
    this.assertCurrent(signal);
    await this.adapter.upload(file.reference, file.bytes, signal);
    this.assertCurrent(signal);
    file.ready = true;
    this.publish();
  }
  /** Mark immediately before invoking the socket send, even if it subsequently throws. */
  markSubmitted() {
    if (!['ready', 'submitted'].includes(this.state))
      throw new MessageAttachmentError('invalid');
    this.state = 'submitted';
    this.publish();
  }
  /** Only an owning transport's definite rejection may reopen cancellation.
   * Network failures and timeouts cannot establish that a message was rejected.
   */
  markRejected() {
    if (this.state === 'submitted') this.state = 'ready';
    this.publish();
  }
  confirm() {
    if (this.state === 'confirmed') return;
    if (this.state !== 'submitted') throw new MessageAttachmentError('invalid');
    this.state = 'confirmed';
    this.files.forEach((file) => {
      file.bytes = new Uint8Array();
    });
    this.publish();
  }
  /** The caller first aborts and awaits any upload. Failed cleanup remains retryable;
   * the server's 24-hour expiration handles a session ending before cleanup. IDs
   * are cancelled even when a reservation response was lost in transit.
   */
  async cancel(signal: AbortSignal): Promise<void> {
    this.assertCurrent(signal);
    if (this.busy || this.state === 'submitted' || this.state === 'confirmed')
      throw new MessageAttachmentError('busy');
    this.busy = true;
    try {
      for (const file of this.files) {
        try {
          await this.adapter.cancel(file.reservation.id, signal);
        } catch (error) {
          if (
            !(error instanceof MessageAttachmentError) ||
            error.code !== 'not_found'
          )
            throw error;
        }
        this.assertCurrent(signal);
      }
      this.state = 'cancelled';
      this.files.forEach((file) => {
        file.bytes = new Uint8Array();
      });
    } finally {
      this.busy = false;
      this.publish();
    }
  }
}
