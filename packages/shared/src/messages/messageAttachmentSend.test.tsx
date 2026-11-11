import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession } from '../auth/activeSession';
import { DirectSession } from '../directMessages/session';
import { DirectError } from '../directMessages/protocol';
import {
  fixture,
  login,
  peer,
  row,
  deferred,
} from '../directMessages/fixtures.test-support';
import { useChannelMessages } from './useChannelMessages';
import { MessageAttachmentUpload } from './attachmentUpload';
import {
  attachment,
  attachmentAdapter,
  attachmentFile,
  attachmentId,
} from './attachments.test-support';
import { attachmentPath, type AttachmentDestination } from './attachments';
import {
  ChannelMessagesError,
  type ChannelMessage,
  type ChannelMessagesAdapter,
  type ChannelMessagesListener,
  type SendChannelMessage,
} from './channelMessages';
const channelId = attachmentId(30);
const serverId = attachmentId(31);
const owners: DirectSession[] = [];
function uploadFor(destination: AttachmentDestination, text = '') {
  const adapter = attachmentAdapter();
  let next = 10;
  return {
    adapter,
    upload: new MessageAttachmentUpload(
      adapter,
      destination,
      text,
      [attachmentFile],
      () => attachmentId(next++),
    ),
  };
}
function references(ids: readonly string[]) {
  return ids.map((id) => ({ ...attachment, id, url: attachmentPath(id) }));
}
function channel() {
  let listener!: ChannelMessagesListener;
  const send = vi.fn(
    async (command: SendChannelMessage): Promise<ChannelMessage> => ({
      id: attachmentId(50),
      authorId: attachmentId(1),
      serverId,
      channelId,
      clientMessageId: command.clientMessageId,
      content: command.content,
      attachments: references(command.attachmentIds ?? []),
      sequence: 1,
      createdAt: row().created_at,
      own: true,
    }),
  );
  const adapter: ChannelMessagesAdapter = {
    loadHistory: async () => ({ messages: [] }),
    connect: async (_, next) => {
      listener = next;
      next.onStatus('connected');
      return { send, close: vi.fn() };
    },
  };
  return {
    adapter,
    send,
    event: (message: ChannelMessage) => listener.onMessage(message),
  };
}
async function direct() {
  const f = fixture();
  f.adapter.history = async () => ({
    items: [],
    has_more: false,
    next_cursor: null,
    through: '0',
  });
  const owner = new DirectSession(f.adapter, f.names, () => attachmentId(99));
  owners.push(owner);
  owner.mount();
  owner.start();
  f.listener().ready();
  await waitFor(() => expect(owner.getSnapshot().connection).toBe('connected'));
  owner.select({ userId: peer, name: 'Peer' });
  await waitFor(() => expect(owner.getSnapshot().loadingHistory).toBe(false));
  f.command.mockImplementation(async (command) => ({
    ...row(),
    content: 'content' in command ? command.content : null,
    client_message_id:
      command.type === 'dm.send.v1'
        ? command.client_message_id
        : row().client_message_id,
    attachments: references(
      command.type === 'dm.send.v1' ? (command.attachment_ids ?? []) : [],
    ),
  }));
  return { ...f, owner };
}
beforeEach(() => login());
afterEach(() => {
  cleanup();
  owners.splice(0).forEach((owner) => owner.dispose());
  clearActiveSession();
});
describe('attachment send integration with existing message owners', () => {
  it('does not reuse an attachment command ID for a later text-only send', async () => {
    const f = channel();
    f.send.mockRejectedValueOnce(new ChannelMessagesError('', 'unavailable'));
    const { upload } = uploadFor({ channel_id: channelId }, 'Caption');
    const { result } = renderHook(() =>
      useChannelMessages(serverId, channelId, f.adapter),
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));
    act(() => result.current.setDraft('Caption'));
    await act(() => result.current.sendAttachments(upload));
    await act(() => result.current.send());
    expect(f.send.mock.calls[1][0].clientMessageId).not.toBe(
      upload.clientMessageId,
    );
    expect(f.send.mock.calls[1][0].attachmentIds).toBeUndefined();
  });
  it('recognizes a recovered channel send without resubmitting it', async () => {
    const f = channel();
    f.send.mockRejectedValueOnce(new ChannelMessagesError('', 'unavailable'));
    const { upload, adapter } = uploadFor({ channel_id: channelId }, 'Caption');
    const { result } = renderHook(() =>
      useChannelMessages(serverId, channelId, f.adapter),
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));
    act(() => result.current.setDraft('Caption'));
    await act(() => result.current.sendAttachments(upload));
    act(() =>
      f.event({
        id: attachmentId(50),
        authorId: attachmentId(1),
        serverId,
        channelId,
        clientMessageId: upload.clientMessageId,
        content: 'Caption',
        sequence: 1,
        createdAt: row().created_at,
        own: true,
        attachments: references([attachmentId(11)]),
      }),
    );
    await act(() => result.current.sendAttachments(upload));
    expect(f.send).toHaveBeenCalledOnce();
    expect(adapter.upload).toHaveBeenCalledOnce();
    expect(upload.getSnapshot().state).toBe('confirmed');
    expect(result.current.draft).toBe('');
  });
  it('allows removing a private caption while retaining the committed files', async () => {
    const f = await direct();
    const { upload } = uploadFor({ recipient_id: peer }, 'Caption');
    await f.owner.getSnapshot().sendAttachments!(upload);
    f.command.mockResolvedValueOnce({
      ...row('1', 1),
      content: '',
      client_message_id: upload.clientMessageId,
      attachments: references([attachmentId(11)]),
    });
    f.owner.getSnapshot().edit(row().id, '');
    await waitFor(() =>
      expect(f.owner.getSnapshot().messages[0].content).toBe(''),
    );
    expect(f.command.mock.calls[1][0]).toMatchObject({
      type: 'dm.edit.v1',
      content: '',
    });
    expect(f.owner.getSnapshot().messages[0].attachments).toHaveLength(1);
  });
  it('uploads a file-only channel send and merges ACK plus event once', async () => {
    const f = channel();
    const { upload, adapter } = uploadFor({ channel_id: channelId });
    const { result } = renderHook(() =>
      useChannelMessages(serverId, channelId, f.adapter),
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));
    await act(() => result.current.sendAttachments(upload));
    expect(adapter.upload).toHaveBeenCalledOnce();
    expect(f.send).toHaveBeenCalledWith(
      expect.objectContaining({
        content: '',
        clientMessageId: upload.clientMessageId,
        attachmentIds: [attachmentId(11)],
      }),
    );
    const saved = await f.send.mock.results[0].value;
    act(() => f.event(saved));
    expect(result.current.messages).toHaveLength(1);
    expect(result.current.messages[0].attachments).toEqual(
      references([attachmentId(11)]),
    );
    expect(upload.getSnapshot().state).toBe('confirmed');
  });
  it('retries the same channel command without uploading again and clears only matching text', async () => {
    const f = channel();
    f.send.mockRejectedValueOnce(new ChannelMessagesError('', 'unavailable'));
    const { upload, adapter } = uploadFor({ channel_id: channelId }, 'Caption');
    const { result } = renderHook(() =>
      useChannelMessages(serverId, channelId, f.adapter),
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));
    act(() => result.current.setDraft('Caption'));
    await act(() => result.current.sendAttachments(upload));
    expect(upload.getSnapshot().state).toBe('submitted');
    await act(() => result.current.sendAttachments(upload));
    expect(f.send.mock.calls[0]).toEqual(f.send.mock.calls[1]);
    expect(adapter.upload).toHaveBeenCalledOnce();
    expect(result.current.draft).toBe('');
  });
  it('does not send after navigation interrupts an upload or when the destination differs', async () => {
    const f = channel();
    const { upload, adapter } = uploadFor({ channel_id: channelId });
    const pending = deferred<typeof attachment>();
    adapter.upload.mockReturnValueOnce(pending.promise);
    const { result, rerender } = renderHook(
      ({ channelId }) => useChannelMessages(serverId, channelId, f.adapter),
      { initialProps: { channelId } },
    );
    await waitFor(() => expect(result.current.status).toBe('connected'));
    let sending!: Promise<void>;
    act(() => {
      sending = result.current.sendAttachments(upload);
    });
    await waitFor(() => expect(adapter.upload).toHaveBeenCalledOnce());
    rerender({ channelId: attachmentId(32) });
    pending.resolve(attachment);
    await act(() => sending);
    await act(() => result.current.sendAttachments(upload));
    expect(f.send).not.toHaveBeenCalled();
    expect(result.current.draftError).toBeTruthy();
  });
  it('submits a private file-only command with the reserved attempt and exposes its metadata', async () => {
    const f = await direct();
    const { upload, adapter } = uploadFor({ recipient_id: peer });
    await f.owner.getSnapshot().sendAttachments!(upload);
    expect(adapter.upload).toHaveBeenCalledOnce();
    expect(f.command).toHaveBeenCalledWith({
      type: 'dm.send.v1',
      recipient_id: peer,
      content: '',
      client_message_id: upload.clientMessageId,
      attachment_ids: [attachmentId(11)],
    });
    expect(f.owner.getSnapshot().messages[0].attachments).toEqual(
      references([attachmentId(11)]),
    );
    expect(upload.getSnapshot().state).toBe('confirmed');
  });
  it('retains uncertain private sends for explicit recovery without reserving again', async () => {
    const f = await direct();
    f.command.mockRejectedValueOnce(new DirectError('uncertain'));
    const { upload, adapter } = uploadFor({ recipient_id: peer });
    await f.owner.getSnapshot().sendAttachments!(upload);
    expect(f.owner.getSnapshot().uncertain).toBe(true);
    f.owner.getSnapshot().retry();
    await waitFor(() =>
      expect(f.owner.getSnapshot().connection).toBe('connected'),
    );
    f.owner.getSnapshot().retry();
    await waitFor(() => expect(f.command).toHaveBeenCalledTimes(2));
    expect(f.command.mock.calls[0]).toEqual(f.command.mock.calls[1]);
    expect(adapter.reserve).toHaveBeenCalledOnce();
    expect(adapter.upload).toHaveBeenCalledOnce();
  });
});
