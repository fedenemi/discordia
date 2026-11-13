import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearActiveSession } from '../auth/activeSession';
import { deferred, login, peer } from '../directMessages/fixtures.test-support';
import { MessageAttachmentUpload } from './attachmentUpload';
import {
  MessageAttachmentError,
  MAX_MESSAGE_ATTACHMENT_BYTES,
} from './attachments';
import {
  attachment,
  attachmentAdapter,
  attachmentFile,
  attachmentId,
} from './attachments.test-support';
const signal = () => new AbortController().signal;
function setup(count = 2) {
  const adapter = attachmentAdapter();
  let nextId = 10;
  const files = Array.from({ length: count }, () => ({
    ...attachmentFile,
    bytes: Uint8Array.from(attachmentFile.bytes),
  }));
  const upload = new MessageAttachmentUpload(
    adapter,
    { recipient_id: peer },
    '',
    files,
    () => attachmentId(nextId++),
  );
  return { adapter, upload, files };
}
beforeEach(() => login());
afterEach(() => clearActiveSession());
describe('immutable attachment upload attempt', () => {
  it('publishes stable observable snapshots and reopens cleanup only after definite rejection', async () => {
    const { adapter, upload } = setup(1);
    const snapshots: string[] = [];
    const unsubscribe = upload.subscribe(() =>
      snapshots.push(upload.getSnapshot().state),
    );
    expect(upload.getSnapshot()).toBe(upload.getSnapshot());
    adapter.upload.mockRejectedValueOnce(
      new MessageAttachmentError('unavailable'),
    );
    await expect(upload.prepare(signal())).rejects.toThrow();
    expect(upload.getSnapshot()).toMatchObject({
      state: 'failed',
      busy: false,
      error: 'unavailable',
    });
    await upload.prepare(signal());
    upload.markSubmitted();
    upload.markRejected();
    await upload.cancel(signal());
    expect(snapshots).toContain('uploading');
    expect(snapshots).toContain('failed');
    expect(snapshots).toContain('ready');
    expect(snapshots.at(-1)).toBe('cancelled');
    unsubscribe();
  });
  it('reuses ready files and original bytes/IDs after partial upload failure', async () => {
    const { adapter, upload, files } = setup();
    adapter.upload.mockResolvedValueOnce(attachment);
    adapter.upload.mockRejectedValueOnce(
      new MessageAttachmentError('unavailable'),
    );
    files[0].bytes[0] = 99;
    await expect(upload.prepare(signal())).rejects.toMatchObject({
      code: 'unavailable',
    });
    expect(upload.getSnapshot().files.map((file) => file.ready)).toEqual([
      true,
      false,
    ]);
    const command = await upload.prepare(signal());
    expect(command).toEqual({
      clientMessageId: attachmentId(10),
      content: '',
      attachmentIds: [attachmentId(11), attachmentId(12)],
    });
    expect(adapter.reserve).toHaveBeenCalledTimes(2);
    expect(adapter.upload).toHaveBeenCalledTimes(3);
    expect(adapter.upload.mock.calls[0][1]).toEqual(new Uint8Array([1, 2, 3]));
    upload.markSubmitted();
    await expect(upload.cancel(signal())).rejects.toMatchObject({
      code: 'busy',
    });
    expect(await upload.prepare(signal())).toEqual(command);
    expect(adapter.upload).toHaveBeenCalledTimes(3);
    upload.confirm();
    expect(upload.getSnapshot().state).toBe('confirmed');
  });
  it('reserves the same ID after a lost reservation response and cancels orphan intentions', async () => {
    const { adapter, upload } = setup(1);
    adapter.reserve.mockRejectedValueOnce(
      new MessageAttachmentError('unavailable'),
    );
    await expect(upload.prepare(signal())).rejects.toThrow();
    await upload.prepare(signal());
    expect(adapter.reserve.mock.calls[0][0]).toEqual(
      adapter.reserve.mock.calls[1][0],
    );
    await upload.cancel(signal());
    expect(adapter.cancel).toHaveBeenCalledWith(
      attachmentId(11),
      expect.any(AbortSignal),
    );
    await expect(upload.prepare(signal())).rejects.toMatchObject({
      code: 'cancelled',
    });
  });
  it('rejects concurrent preparation, aborted and cross-login completions', async () => {
    const { adapter, upload } = setup(1);
    const pending = deferred<Awaited<ReturnType<typeof adapter.reserve>>>();
    adapter.reserve.mockReturnValueOnce(pending.promise);
    const controller = new AbortController();
    const preparing = upload.prepare(controller.signal);
    await expect(upload.prepare(signal())).rejects.toMatchObject({
      code: 'busy',
    });
    controller.abort();
    pending.resolve(attachment);
    await expect(preparing).rejects.toMatchObject({ code: 'cancelled' });
    expect(adapter.upload).not.toHaveBeenCalled();
    login(attachmentId(99));
    await expect(upload.prepare(signal())).rejects.toMatchObject({
      code: 'session',
    });
  });
  it('enforces file count, original metadata, bytes and hash before any reservation', () => {
    const adapter = attachmentAdapter();
    const make = (files = [attachmentFile]) =>
      new MessageAttachmentUpload(adapter, { recipient_id: peer }, '', files);
    expect(() => make([])).toThrow();
    expect(() => make(Array(6).fill(attachmentFile))).toThrow();
    expect(() => make([{ ...attachmentFile, sha256: 'invalid' }])).toThrow();
    expect(() =>
      make([{ ...attachmentFile, bytes: new Uint8Array() }]),
    ).toThrow();
    expect(() =>
      make([
        {
          ...attachmentFile,
          bytes: new Uint8Array(MAX_MESSAGE_ATTACHMENT_BYTES + 1),
        },
      ]),
    ).toThrowError(expect.objectContaining({ code: 'too_large' }));
    expect(adapter.reserve).not.toHaveBeenCalled();
  });
});
