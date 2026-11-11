import { act, createElement } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';
import type { useAttachmentDraft } from '@discordia/shared';
import { AttachmentPicker } from './Attachments';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const native = vi.hoisted(() => ({
  pick: vi.fn(async () => ({
    canceled: false,
    assets: [{ uri: 'content://provider/document/1', name: 'file.pdf' }],
  })),
  prepare: vi.fn(async () => ({
    filename: 'file.pdf',
    contentType: 'application/pdf',
    bytes: new Uint8Array([1]),
    sha256: 'a'.repeat(64),
  })),
  removeFile: vi.fn(),
}));
vi.mock('react-native', async () => {
  const { nativePresentation } = await import('../../../tests/nativePresentation');
  return nativePresentation;
});
vi.mock('expo-document-picker', () => ({ getDocumentAsync: native.pick }));
vi.mock('expo-file-system', () => ({
  File: class {
    delete = native.removeFile;
  },
}));
vi.mock('../../core/mobileMessageAttachments', () => ({
  prepareMobileMessageAttachment: native.prepare,
}));
vi.mock('../../components/ui/Icon', () => ({
  IconButton: (props: object) => createElement('IconButton', props),
}));

it('reads the granted document URI and never deletes the selected original', async () => {
  const add = vi.fn(async (prepare: (signal: AbortSignal) => Promise<unknown>) =>
    prepare(new AbortController().signal),
  );
  const draft = {
    files: [],
    busy: false,
    locked: false,
    error: '',
    add,
  } as unknown as ReturnType<typeof useAttachmentDraft>;
  const root = createRoot({ textComponentTypes: ['Text'] });
  await act(async () => root.render(<AttachmentPicker draft={draft} />));
  const button = root.container.queryAll(node => node.type === 'IconButton')[0];
  await act(async () => {
    button.props.onPress();
    await vi.waitFor(() => expect(native.prepare).toHaveBeenCalledOnce());
  });
  expect(native.pick).toHaveBeenCalledWith(
    expect.objectContaining({ multiple: true, copyToCacheDirectory: false }),
  );
  expect(native.prepare).toHaveBeenCalledWith(
    'content://provider/document/1',
    'file.pdf',
    expect.any(AbortSignal),
  );
  expect(native.removeFile).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});
