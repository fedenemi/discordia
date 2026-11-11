import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useAttachmentDraft } from '@discordia/shared';
import { AttachmentDraftPreview, AttachmentPicker } from './Attachments';
vi.mock('../../core/webMessageAttachments', () => ({
  prepareWebMessageAttachment: async (file: File) => ({
    filename: file.name,
    contentType: 'application/pdf',
    bytes: new Uint8Array([1]),
    sha256: 'a'.repeat(64),
  }),
}));
afterEach(cleanup);
function Harness() {
  const draft = useAttachmentDraft(
    'channel',
    { channel_id: '00000000-0000-4000-8000-000000000001' },
    'http://gateway.test',
  );
  return (
    <>
      <AttachmentDraftPreview draft={draft} />
      <AttachmentPicker draft={draft} />
    </>
  );
}
it('lists selected files and removes an individual file before sending', async () => {
  render(<Harness />);
  const input = screen.getByLabelText('Seleccionar archivos');
  expect(input).not.toBeVisible();
  const openPicker = vi.spyOn(input, 'click');
  fireEvent.click(screen.getByRole('button', { name: 'Adjuntar archivos' }));
  expect(openPicker).toHaveBeenCalledOnce();
  await act(async () =>
    fireEvent.change(screen.getByLabelText('Seleccionar archivos'), {
      target: {
        files: [new File(['a'], 'first.pdf'), new File(['b'], 'second.pdf')],
      },
    }),
  );
  expect(
    screen.getByRole('button', { name: 'Quitar first.pdf' }),
  ).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Quitar first.pdf' }));
  expect(screen.queryByRole('button', { name: 'Quitar first.pdf' })).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Quitar second.pdf' }),
  ).toBeEnabled();
});
it('rejects a selection above five files with accessible feedback', async () => {
  render(<Harness />);
  await act(async () =>
    fireEvent.change(screen.getByLabelText('Seleccionar archivos'), {
      target: {
        files: Array.from({ length: 6 }, (_, i) => new File(['a'], `${i}.pdf`)),
      },
    }),
  );
  expect(screen.getByRole('alert')).toHaveTextContent('cinco');
  expect(screen.queryByRole('button', { name: /Quitar/ })).toBeNull();
});
