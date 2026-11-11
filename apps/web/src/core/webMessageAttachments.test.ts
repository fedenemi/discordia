import { webcrypto } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareWebMessageAttachment } from './webMessageAttachments';
afterEach(() => vi.unstubAllGlobals());
describe('Web attachment byte preparation', () => {
  it('hashes original bytes without modifying the selected file', async () => {
    vi.stubGlobal('crypto', webcrypto);
    const bytes = new TextEncoder().encode('abc');
    const file = new File([bytes], 'notes.pdf', { type: 'application/pdf' });
    Object.defineProperty(file, 'arrayBuffer', {
      value: async () => bytes.buffer,
    });
    const prepared = await prepareWebMessageAttachment(
      file,
      new AbortController().signal,
    );
    expect(Array.from(prepared.bytes)).toEqual(Array.from(bytes));
    expect(prepared.sha256).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(prepared.filename).toBe('notes.pdf');
  });
  it('rejects unsupported files before reading and ignores a cancelled read', async () => {
    vi.stubGlobal('crypto', webcrypto);
    const controller = new AbortController();
    const file = new File(['abc'], 'image.gif', { type: 'image/gif' });
    await expect(
      prepareWebMessageAttachment(file, controller.signal),
    ).rejects.toMatchObject({ code: 'invalid' });
    const pdf = new File(['abc'], 'notes.pdf', { type: 'application/pdf' });
    Object.defineProperty(pdf, 'arrayBuffer', {
      value: async () => {
        controller.abort();
        return new Uint8Array([1, 2, 3]).buffer;
      },
    });
    await expect(
      prepareWebMessageAttachment(pdf, controller.signal),
    ).rejects.toMatchObject({ code: 'cancelled' });
  });
});
