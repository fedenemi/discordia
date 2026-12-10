import { MessageAttachmentError } from '../messages/attachments';
import type { MessageAttachmentUpload } from '../messages/attachmentUpload';
import { getActiveSession } from '../auth/activeSession';
import { validateChannelMessage } from '../messages/channelMessages';
import type { ProfileSummariesReader } from '../profile/gatewayProfileNames';
import type { DirectMessagesViewModel, DirectRecipient } from './presentation';
import {
  DirectError,
  isDirectId,
  mergeDirectRows,
  type DirectAdapter,
  type DirectCommand,
  type DirectConnectionHandle,
  type DirectRow,
  type DirectSummary,
} from './protocol';

type History = {
  rows: DirectRow[];
  cursor: string;
  through?: string;
  pageAfter?: string;
  more: boolean;
};
type Attempt = {
  command: DirectCommand;
  recipient: string;
  upload?: MessageAttachmentUpload;
};
const freshHistory = (): History => ({ rows: [], cursor: '0', more: false });
const safeError = (error: unknown, command?: DirectCommand) => {
  if (error instanceof MessageAttachmentError) return error.message;
  if (!(error instanceof DirectError))
    return 'No pudimos completar la operación. Reintentá para recuperar los mensajes.';
  if (error.code === 'delivery_unavailable')
    return 'El mensaje está guardado, pero se interrumpió la entrega en vivo.';
  if (error.code === 'not_found' && command?.type === 'dm.send.v1')
    return 'El contacto privado no está disponible. Tu borrador y el historial se conservaron.';
  return 'No pudimos completar la operación. Reintentá para recuperar los mensajes.';
};

/** Private in-memory state belongs to one immutable login. Navigation never owns
 * the socket. Recovery buffers events, rereads loaded positions for mutations,
 * then merges newer revisions; only contiguous creation positions move cursors.
 */
export class DirectSession {
  private summaries = new Map<string, DirectSummary>();
  private order: string[] = [];
  private histories = new Map<string, History>();
  private recipients = new Map<string, DirectRecipient>();
  private drafts = new Map<string, string>();
  private selected: DirectRecipient | null = null;
  private next: string | null = null;
  private loadingList = false;
  private loadingHistory = false;
  private loadingMore = false;
  private status: DirectMessagesViewModel['connection'] = 'disconnected';
  private error: string | null = null;
  private pending = false;
  private uploading?: AbortController;
  private attempt?: Attempt;
  private uncertain = false;
  private controller?: AbortController;
  private connection?: DirectConnectionHandle;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private retryDelay = 1000;
  private suspended = false;
  private retired = false;
  private ready = false;
  private readGeneration = 0;
  private needsReconciliation = false;
  private recovering = false;
  private recoverAgain = false;
  private buffered: DirectRow[] = [];
  private listeners = new Set<() => void>();
  private identity = getActiveSession()?.identity;
  private snapshot: DirectMessagesViewModel;
  constructor(
    private adapter: DirectAdapter,
    private names: ProfileSummariesReader,
    private createId: () => string,
  ) {
    this.snapshot = this.view();
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.snapshot;
  private current(signal?: AbortSignal) {
    const next = getActiveSession()?.identity;
    return (
      !this.retired &&
      !signal?.aborted &&
      !!this.identity &&
      next?.userId === this.identity.userId &&
      next?.sessionId === this.identity.sessionId
    );
  }
  private emit() {
    if (!this.current()) return;
    this.snapshot = this.view();
    this.listeners.forEach((listener) => listener());
  }
  private recipient(id: string): DirectRecipient {
    return (
      this.recipients.get(id) ?? { userId: id, name: 'Nombre no disponible' }
    );
  }
  private conversation(recipient = this.selected?.userId) {
    return [...this.summaries.values()].find((row) =>
      row.participants.includes(recipient ?? ''),
    );
  }
  private history(id: string) {
    if (!this.histories.has(id)) this.histories.set(id, freshHistory());
    return this.histories.get(id)!;
  }
  private view(): DirectMessagesViewModel {
    const conversation = this.conversation();
    const history = conversation && this.histories.get(conversation.id);
    return {
      conversationId: conversation?.id,
      conversations: this.order.flatMap((id) => {
        const row = this.summaries.get(id);
        return row
          ? [
              {
                id,
                recipient: this.recipient(
                  row.participants.find((id) => id !== this.identity?.userId)!,
                ),
              },
            ]
          : [];
      }),
      selected: this.selected ? this.recipient(this.selected.userId) : null,
      messages: (history?.rows ?? []).map((row) => ({
        id: row.id,
        authorId: row.author_id,
        content: row.content ?? 'Mensaje eliminado',
        createdAt: row.created_at,
        attachments: row.attachments ?? [],
        deleted: !!row.deleted_at,
        own: row.author_id === this.identity?.userId,
        author:
          row.author_id === this.identity?.userId
            ? 'Vos'
            : this.recipient(row.author_id).name,
        edited: !!row.edited_at,
      })),
      connection: this.status,
      loadingConversations: this.loadingList,
      loadingHistory: this.loadingHistory,
      loadingMore: this.loadingMore,
      hasMoreConversations: !!this.next,
      hasMoreHistory: !!history?.more,
      pending: this.pending,
      uncertain: this.uncertain,
      error: this.error,
      draft: this.drafts.get(this.selected?.userId ?? '') ?? '',
      ...this.actions,
    };
  }
  private get actions() {
    return {
      select: this.select,
      back: () => {
        this.uploading?.abort();
        this.selected = null;
        this.emit();
      },
      loadMoreConversations: () => {
        void this.moreConversations();
      },
      loadMoreHistory: () => {
        void this.moreHistory();
      },
      setDraft: (value: string) => {
        if (this.selected) this.drafts.set(this.selected.userId, value);
        this.emit();
      },
      send: () => {
        void this.send();
      },
      sendAttachments: (upload: MessageAttachmentUpload) =>
        this.sendAttachments(upload),
      retry: () => {
        void this.retry();
      },
      edit: (id: string, content: string) => {
        void this.mutate(id, content);
      },
      delete: (id: string) => {
        void this.mutate(id);
      },
    };
  }
  mount = () => {
    this.retired = false;
    this.suspended = false;
  };
  start = () => {
    if (!this.current() || this.suspended) return;
    clearTimeout(this.retryTimer);
    this.controller?.abort();
    this.connection?.close();
    const controller = new AbortController();
    this.controller = controller;
    this.ready = false;
    this.recovering = false;
    this.recoverAgain = false;
    this.buffered = [];
    this.readGeneration++;
    this.loadingHistory = this.loadingMore = false;
    this.status = 'connecting';
    this.emit();
    try {
      this.connection = this.adapter.connect(
        {
          ready: () => {
            if (this.current(controller.signal)) {
              this.ready = true;
              void this.reconcile();
            }
          },
          row: (row) => {
            if (this.current(controller.signal)) this.receive(row);
          },
          recovery: (id) => {
            if (!this.current(controller.signal)) return;
            this.history(id);
            void this.reconcile();
          },
          error: (error) => {
            if (this.current(controller.signal)) {
              this.error = safeError(error);
              this.emit();
            }
          },
          closed: () => {
            if (this.current(controller.signal)) this.disconnected();
          },
        },
        controller.signal,
      );
    } catch {
      this.disconnected();
    }
  };
  private disconnected() {
    this.ready = false;
    this.status = 'disconnected';
    this.controller?.abort();
    this.connection?.close();
    this.loadingList = this.loadingHistory = this.loadingMore = false;
    this.error = 'Se interrumpió la conexión. Reintentando…';
    this.emit();
    if (!this.suspended && this.current()) {
      clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(this.start, this.retryDelay);
      this.retryDelay = Math.min(this.retryDelay * 2, 30_000);
    }
  }
  suspend = () => {
    this.uploading?.abort();
    this.suspended = true;
    clearTimeout(this.retryTimer);
    this.controller?.abort();
    this.connection?.close();
    this.ready = false;
    this.status = 'disconnected';
    this.loadingList = this.loadingHistory = this.loadingMore = false;
    this.emit();
  };
  resume = () => {
    if (this.suspended) {
      this.suspended = false;
      this.start();
    }
  };
  dispose = () => {
    this.retired = true;
    this.suspend();
    this.summaries.clear();
    this.histories.clear();
    this.recipients.clear();
    this.drafts.clear();
    this.order = [];
    this.selected = null;
    this.attempt = undefined;
    this.buffered = [];
    this.pending = this.uncertain = false;
    this.error = null;
    this.snapshot = this.view();
  };
  select = (recipient: DirectRecipient) => {
    if (
      !this.current() ||
      !isDirectId(recipient.userId) ||
      recipient.userId === this.identity?.userId
    )
      return;
    const existing = this.recipients.get(recipient.userId);
    const merged: DirectRecipient = {
      ...existing,
      ...recipient,
      avatarUrl:
        recipient.avatarUrl !== undefined
          ? recipient.avatarUrl
          : (existing?.avatarUrl ?? null),
      name: recipient.name || existing?.name || 'Nombre no disponible',
    };
    this.recipients.set(recipient.userId, merged);
    if (this.selected?.userId !== recipient.userId) this.uploading?.abort();
    this.selected = merged;
    this.error = null;
    this.emit();
    if (this.ready) void this.readSelected();
  };
  private async readSelected() {
    const signal = this.controller?.signal;
    const recipient = this.selected?.userId;
    if (!signal || !recipient || this.loadingHistory || this.recovering) return;
    const generation = this.readGeneration;
    this.loadingHistory = true;
    this.emit();
    try {
      const row = await this.adapter.withRecipient(recipient, signal);
      if (!this.current(signal) || generation !== this.readGeneration) return;
      if (row) {
        this.summaries.set(row.id, row);
        if (!this.histories.has(row.id)) await this.readPage(row.id, signal);
      }
      await this.resolveNames(signal);
    } catch (error) {
      if (this.current(signal)) this.error = safeError(error);
    } finally {
      if (this.current(signal)) {
        this.loadingHistory = false;
        this.emit();
        if (this.selected?.userId !== recipient) void this.readSelected();
      }
    }
  }
  private async readPage(
    id: string,
    signal: AbortSignal,
    after = '0',
    through?: string,
  ) {
    const generation = this.readGeneration;
    const page = await this.adapter.history(id, signal, after, through);
    if (!this.current(signal) || generation !== this.readGeneration) return;
    const history = this.history(id);
    for (const row of page.items) this.merge(row);
    history.through = page.through;
    history.more = page.has_more;
    history.pageAfter = page.next_cursor ?? page.through;
  }
  /** Validate recovered attachment identity before publishing any private row.
   * A tombstone still confirms the original send but intentionally has no files.
   */
  private merge(row: DirectRow) {
    const command = this.attempt?.command;
    const matches =
      command?.type === 'dm.send.v1' &&
      row.author_id === this.identity?.userId &&
      row.client_message_id === command.client_message_id &&
      row.recipient_id === command.recipient_id;
    if (
      matches &&
      command.attachment_ids &&
      !row.deleted_at &&
      JSON.stringify(row.attachments?.map((file) => file.id) ?? []) !==
        JSON.stringify(command.attachment_ids)
    )
      throw new DirectError('unavailable');
    const history = this.history(row.conversation_id);
    history.rows = mergeDirectRows(history.rows, row);
    const positions = new Set(history.rows.map((item) => item.sequence));
    while (positions.has(String(BigInt(history.cursor) + 1n)))
      history.cursor = String(BigInt(history.cursor) + 1n);
    if (matches) this.confirmSend();
  }
  private receive(row: DirectRow) {
    if (this.recovering) {
      if (this.buffered.length >= 2000) {
        this.disconnected();
        return;
      }
      this.buffered.push(row);
      return;
    }
    try {
      const before = this.history(row.conversation_id).cursor;
      this.merge(row);
      this.emit();
      if (
        !this.summaries.has(row.conversation_id) ||
        BigInt(row.sequence) > BigInt(before) + 1n
      )
        void this.reconcile();
    } catch {
      this.disconnected();
    }
  }
  private async refreshList(signal: AbortSignal) {
    const wanted = this.order.length;
    let cursor: string | undefined;
    const order: string[] = [];
    const cursors = new Set<string>();
    do {
      if (cursor && cursors.has(cursor)) throw new DirectError('unavailable');
      if (cursor) cursors.add(cursor);
      const page = await this.adapter.list(signal, cursor);
      if (!this.current(signal)) return;
      for (const row of page.items) {
        this.summaries.set(row.id, row);
        if (!order.includes(row.id)) order.push(row.id);
      }
      this.next = page.next_cursor;
      cursor = page.next_cursor ?? undefined;
    } while (cursor && order.length < wanted);
    this.order = order;
  }
  /** Full fixed-bound replay on reconnect also refreshes previously loaded edits
   * and tombstones. Pages never chase arrivals beyond their captured through.
   * A control during recovery requests one serialized follow-up, not parallel reads.
   */
  private async reconcile() {
    if (!this.ready || !this.current()) return;
    if (this.recovering) {
      this.recoverAgain = true;
      return;
    }
    const signal = this.controller!.signal;
    this.loadingList = this.recovering = true;
    this.readGeneration++;
    this.loadingMore = false;
    this.loadingHistory = !!this.selected;
    this.status = 'recovering';
    this.emit();
    try {
      await this.refreshList(signal);
      await this.refreshHistories(signal);
      if (!this.current(signal)) return;
      await this.resolveNames(signal);
      if (!this.current(signal)) return;
      this.drainBuffered();
      this.needsReconciliation = false;
      if (this.attempt?.command.type !== 'dm.send.v1') {
        this.attempt = undefined;
        this.uncertain = false;
      }
      this.status = 'connected';
      this.retryDelay = 1000;
      this.error = this.uncertain
        ? 'El envío no está confirmado. Reintentar conserva el intento original.'
        : null;
    } catch (error) {
      if (this.current(signal)) {
        this.error = safeError(error);
        this.disconnected();
      }
    } finally {
      if (this.current(signal)) {
        this.loadingList = this.loadingHistory = false;
        this.recovering = false;
        this.emit();
        if (this.recoverAgain) {
          this.recoverAgain = false;
          void this.reconcile();
        } else if (this.needsSelectedHistory()) void this.readSelected();
      }
    }
  }
  private needsSelectedHistory() {
    const conversation = this.conversation();
    return (
      !!this.selected && (!conversation || !this.histories.has(conversation.id))
    );
  }
  private async refreshHistories(signal: AbortSignal) {
    const ids = new Set(this.histories.keys());
    const selected = this.conversation();
    for (const id of ids) await this.recoverHistory(id, signal);
    if (selected && !ids.has(selected.id))
      await this.readPage(selected.id, signal);
  }
  private drainBuffered() {
    for (const row of this.buffered.splice(0)) {
      const cursor = this.history(row.conversation_id).cursor;
      this.merge(row);
      if (
        !this.summaries.has(row.conversation_id) ||
        BigInt(row.sequence) > BigInt(cursor) + 1n
      )
        this.recoverAgain = true;
    }
  }
  private async recoverHistory(id: string, signal: AbortSignal) {
    let after = '0';
    let through: string | undefined;
    do {
      const page = await this.adapter.history(id, signal, after, through);
      if (!this.current(signal)) return;
      for (const row of page.items) this.merge(row);
      through = page.through;
      after = page.next_cursor ?? through;
      this.history(id).through = through;
      this.history(id).more = page.has_more;
      this.history(id).pageAfter = page.next_cursor ?? page.through;
      if (!page.has_more) break;
    } while (this.current(signal));
  }
  private async resolveNames(signal: AbortSignal) {
    const ids = [
      ...new Set([
        ...[...this.summaries.values()]
          .flatMap((row) => row.participants)
          .filter((id) => id !== this.identity?.userId),
        ...(this.selected?.userId ? [this.selected.userId] : []),
      ]),
    ];
    if (!ids.length) return;
    try {
      const result = await this.names(ids, signal);
      if (!this.current(signal)) return;
      result.forEach((profile, id) => {
        const existing = this.recipients.get(id);
        this.recipients.set(id, {
          userId: id,
          name: profile.displayName || existing?.name || 'Nombre no disponible',
          avatarUrl:
            profile.avatarUrl !== undefined
              ? profile.avatarUrl
              : (existing?.avatarUrl ?? null),
        });
      });
      this.emit();
    } catch {
      /* Name enrichment never gates message delivery. */
    }
  }
  private async moreConversations() {
    const signal = this.controller?.signal;
    if (
      !signal ||
      !this.next ||
      this.loadingMore ||
      this.status !== 'connected'
    )
      return;
    const generation = this.readGeneration;
    this.loadingMore = true;
    this.emit();
    try {
      const page = await this.adapter.list(signal, this.next);
      if (!this.current(signal) || generation !== this.readGeneration) return;
      for (const row of page.items) {
        this.summaries.set(row.id, row);
        if (!this.order.includes(row.id)) this.order.push(row.id);
      }
      this.next = page.next_cursor;
      await this.resolveNames(signal);
    } catch (error) {
      if (this.current(signal)) this.error = safeError(error);
    } finally {
      if (this.current(signal)) {
        this.loadingMore = false;
        this.emit();
      }
    }
  }
  private async moreHistory() {
    const signal = this.controller?.signal;
    const row = this.conversation();
    if (!signal || !row || this.loadingMore || this.status !== 'connected')
      return;
    const history = this.history(row.id);
    if (!history.more) return;
    this.loadingMore = true;
    this.emit();
    try {
      await this.readPage(
        row.id,
        signal,
        history.pageAfter ?? '0',
        history.through,
      );
    } catch (error) {
      if (this.current(signal)) this.error = safeError(error);
    } finally {
      if (this.current(signal)) {
        this.loadingMore = false;
        this.emit();
      }
    }
  }
  private available() {
    return (
      this.current() &&
      this.status === 'connected' &&
      !this.pending &&
      !this.uncertain &&
      !this.needsReconciliation &&
      !!this.selected
    );
  }
  private async send() {
    if (!this.available()) return;
    const recipient = this.selected!.userId;
    const content = this.drafts.get(recipient) ?? '';
    const error = validateChannelMessage(content);
    if (error) {
      this.error = error;
      this.emit();
      return;
    }
    this.attempt = {
      recipient,
      command: {
        type: 'dm.send.v1',
        recipient_id: recipient,
        content,
        client_message_id: this.createId(),
      },
    };
    await this.execute(this.attempt);
  }
  /** Upload admission shares the existing one-command gate. Navigation cancels
   * pre-send work; a submitted attempt instead belongs to durable reconciliation.
   * The immutable upload captures text, recipient and IDs before any HTTP I/O.
   */
  private async sendAttachments(upload: MessageAttachmentUpload) {
    if (upload.getSnapshot().state === 'confirmed' || !this.available()) return;
    const recipient = this.selected!.userId;
    if (
      upload.destination.recipient_id !== recipient ||
      upload.destination.channel_id !== undefined
    ) {
      this.error = 'El adjunto pertenece a otra conversación.';
      this.emit();
      return;
    }
    const controller = new AbortController();
    this.uploading = controller;
    this.pending = true;
    this.error = null;
    this.emit();
    try {
      const input = await upload.prepare(controller.signal);
      if (
        !this.current(controller.signal) ||
        this.suspended ||
        this.selected?.userId !== recipient ||
        !this.ready
      )
        return;
      const attempt: Attempt = {
        recipient,
        upload,
        command: {
          type: 'dm.send.v1',
          recipient_id: recipient,
          content: input.content,
          client_message_id: input.clientMessageId,
          attachment_ids: input.attachmentIds,
        },
      };
      upload.markSubmitted();
      this.attempt = attempt;
      await this.execute(attempt);
    } catch (error) {
      if (this.current(controller.signal)) this.error = safeError(error);
    } finally {
      if (this.uploading === controller) {
        this.uploading = undefined;
        this.pending = false;
        this.emit();
      }
    }
  }
  private async mutate(id: string, content?: string) {
    if (!this.available()) return;
    const row = this.conversation();
    const message =
      row && this.history(row.id).rows.find((item) => item.id === id);
    if (
      !message ||
      message.author_id !== this.identity?.userId ||
      message.deleted_at
    )
      return;
    if (
      content !== undefined &&
      validateChannelMessage(content, message.attachments?.length)
    ) {
      this.error = validateChannelMessage(
        content,
        message.attachments?.length,
      )!;
      this.emit();
      return;
    }
    const target = { conversation_id: message.conversation_id, message_id: id };
    this.attempt = {
      recipient: this.selected!.userId,
      command:
        content === undefined
          ? { type: 'dm.delete.v1', ...target }
          : { type: 'dm.edit.v1', ...target, content },
    };
    await this.execute(this.attempt);
  }
  private confirmSend() {
    const attempt = this.attempt;
    if (attempt?.command.type !== 'dm.send.v1') return;
    if (this.drafts.get(attempt.recipient) === attempt.command.content)
      this.drafts.set(attempt.recipient, '');
    attempt.upload?.confirm();
    this.attempt = undefined;
    this.uncertain = false;
  }
  private async execute(attempt: Attempt) {
    this.pending = true;
    this.error = null;
    this.emit();
    try {
      const row = await this.connection!.command(attempt.command);
      if (!this.current()) return;
      this.merge(row);
      if (this.attempt === attempt) {
        this.attempt = undefined;
        this.uncertain = false;
      }
      if (
        !this.summaries.has(row.conversation_id) ||
        !this.order.includes(row.conversation_id)
      )
        void this.reconcile();
    } catch (error) {
      if (!this.current() || this.retired) return;
      if (this.attempt === attempt) {
        if (
          error instanceof DirectError &&
          ['not_found', 'invalid_request'].includes(error.code)
        )
          attempt.upload?.markRejected();
        this.uncertain =
          error instanceof DirectError && error.code === 'uncertain';
        if (this.uncertain) this.needsReconciliation = true;
        else this.attempt = undefined;
      }
      this.error = safeError(error, attempt.command);
    } finally {
      if (this.current()) {
        this.pending = false;
        this.emit();
      }
    }
  }
  private async retry() {
    if (!this.current() || this.pending || this.suspended) return;
    if (this.status !== 'connected') {
      this.start();
      return;
    }
    if (this.needsReconciliation) {
      await this.reconcile();
      return;
    }
    if (this.uncertain && this.attempt?.command.type === 'dm.send.v1') {
      await this.execute(this.attempt);
      return;
    }
    await this.reconcile();
  }
}
