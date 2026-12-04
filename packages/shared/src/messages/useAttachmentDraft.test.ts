import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useAttachmentDraft } from './useAttachmentDraft';
import { attachmentFile } from './attachments.test-support';
import { login, peer, deferred } from '../directMessages/fixtures.test-support';
import { clearActiveSession } from '../auth/activeSession';
afterEach(() => {
  cleanup();
  clearActiveSession();
});
it('selects/removes files and clears them on recipient navigation', async () => {
  login();
  const { result, rerender } = renderHook(
    ({ key }) =>
      useAttachmentDraft(key, { recipient_id: peer }, 'http://gateway.test'),
    { initialProps: { key: 'first' } },
  );
  await act(() => result.current.add(async () => [attachmentFile]));
  expect(result.current.files).toHaveLength(1);
  act(() => result.current.remove(0));
  expect(result.current.files).toHaveLength(0);
  await act(() => result.current.add(async () => [attachmentFile]));
  rerender({ key: 'second' });
  expect(result.current.files).toHaveLength(0);
});
it('ignores late picker results after navigation and rejects excessive selection', async () => {
  login();
  const pending = deferred<readonly (typeof attachmentFile)[]>();
  const { result, rerender } = renderHook(
    ({ key }) =>
      useAttachmentDraft(key, { recipient_id: peer }, 'http://gateway.test'),
    { initialProps: { key: 'first' } },
  );
  let selecting!: Promise<void>;
  act(() => {
    selecting = result.current.add(() => pending.promise);
  });
  rerender({ key: 'second' });
  pending.resolve([attachmentFile]);
  await act(() => selecting);
  expect(result.current.files).toHaveLength(0);
  await act(() =>
    result.current.add(async () => Array(6).fill(attachmentFile)),
  );
  expect(result.current.error).toBeTruthy();
  expect(result.current.files).toHaveLength(0);
});

vi.mock('./gatewayMessageAttachments', async () => {
  const { attachmentAdapter } = await import('./attachments.test-support');
  return { createGatewayMessageAttachments: () => attachmentAdapter() };
});
it('retains the original caption and IDs through an uncertain send and clears on confirmation', async () => {
  login();
  const { result } = renderHook(() =>
    useAttachmentDraft('peer', { recipient_id: peer }, 'http://gateway.test'),
  );
  await act(() => result.current.add(async () => [attachmentFile]));
  let original = '';
  await act(() =>
    result.current.send('Original', async (upload) => {
      original = JSON.stringify(
        await upload.prepare(new AbortController().signal),
      );
      upload.markSubmitted();
    }),
  );
  expect(result.current.error).toBe('');
  expect(result.current.locked).toBe(true);
  await act(() =>
    result.current.send('Changed draft', async (upload) => {
      expect(
        JSON.stringify(await upload.prepare(new AbortController().signal)),
      ).toBe(original);
      upload.markSubmitted();
      upload.confirm();
    }),
  );
  expect(result.current.files).toHaveLength(0);
  expect(result.current.error).toBe('');
});
it('unlocks the draft and lets the user edit or remove files after a definite rejection', async () => {
  login();
  const { result } = renderHook(() =>
    useAttachmentDraft('peer', { recipient_id: peer }, 'http://gateway.test'),
  );
  await act(() => result.current.add(async () => [attachmentFile]));
  await act(() =>
    result.current.send('Blocked word', async (upload) => {
      await upload.prepare(new AbortController().signal);
      upload.markSubmitted();
      upload.markRejected();
    }),
  );
  expect(result.current.locked).toBe(false);
  expect(result.current.files).toHaveLength(1);
  await act(() =>
    result.current.send('Clean text', async (upload) => {
      const prepared = await upload.prepare(new AbortController().signal);
      expect(prepared.content).toBe('Clean text');
      upload.markSubmitted();
      upload.confirm();
    }),
  );
  expect(result.current.files).toHaveLength(0);
  expect(result.current.locked).toBe(false);
});
it('unlocks the draft so an invalid file can be removed when preparation fails', async () => {
  login();
  const { MessageAttachmentError } = await import('./attachments');
  const { result } = renderHook(() =>
    useAttachmentDraft('peer', { recipient_id: peer }, 'http://gateway.test'),
  );
  await act(() => result.current.add(async () => [attachmentFile]));
  await act(() =>
    result.current.send('', async () => {
      throw new MessageAttachmentError('invalid');
    }),
  );
  expect(result.current.error).toBeTruthy();
  expect(result.current.locked).toBe(false);
  act(() => result.current.remove(0));
  expect(result.current.files).toHaveLength(0);
});
