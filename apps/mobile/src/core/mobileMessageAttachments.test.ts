import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareMobileMessageAttachment } from './mobileMessageAttachments';
const native = vi.hoisted(() => ({
  exists: true,
  size: 7,
  readBytes: vi.fn(() => new TextEncoder().encode('%PDF-1.7')),
  close: vi.fn(),
  open: vi.fn((mode: string) => {
    if (mode !== 'r') throw new Error('Expected read-only access');
    if (!native.exists) throw new Error('Missing file');
    return { readBytes: native.readBytes, close: native.close };
  }),
  digest: vi.fn(async () => new Uint8Array(32).fill(10).buffer),
}));
vi.mock('expo-file-system', () => ({
  FileMode: { ReadOnly: 'r' },
  File: class {
    exists = native.exists;
    size = native.size;
    open = native.open;
  },
}));
vi.mock('expo-crypto', () => ({
  randomUUID: () => '00000000-0000-4000-8000-000000000001',
  digest: native.digest,
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
}));
afterEach(() => {
  native.exists = true;
  native.size = 7;
  vi.clearAllMocks();
});
describe('Android attachment byte preparation', () => {
  it('reads the original cached URI and hashes binary bytes with Expo', async () => {
    const prepared = await prepareMobileMessageAttachment(
      'file:///private/notes.pdf',
      'notes.pdf',
      new AbortController().signal,
    );
    expect(prepared.bytes).toEqual(new TextEncoder().encode('%PDF-1.7'));
    expect(prepared.contentType).toBe('application/pdf');
    expect(native.close).toHaveBeenCalledOnce();
    expect(native.open).toHaveBeenCalledWith('r');
    expect(native.readBytes).toHaveBeenCalledWith(10 * 1024 * 1024 + 1);
    expect(prepared.sha256).toBe('0a'.repeat(32));
    expect(native.digest).toHaveBeenCalledWith(
      'SHA-256',
      new TextEncoder().encode('%PDF-1.7'),
    );
  });
  it.each([
    ['\xff\xd8\xff', 'image/jpeg'],
    ['\x89PNG\r\n\x1a\n', 'image/png'],
    ['RIFF\x00\x00\x00\x00WEBP', 'image/webp'],
  ])('recognizes image headers without picker metadata', async (header, contentType) => {
    native.size = 0;
    native.readBytes.mockReturnValueOnce(
      Uint8Array.from(header, char => char.charCodeAt(0)),
    );
    const prepared = await prepareMobileMessageAttachment(
      'file:///private/image',
      'image',
      new AbortController().signal,
    );
    expect(prepared.contentType).toBe(contentType);
  });
  it('rejects unrelated bytes even with a supported extension', async () => {
    native.readBytes.mockReturnValueOnce(new TextEncoder().encode('not a PDF'));
    await expect(
      prepareMobileMessageAttachment(
        'file:///private/notes.pdf',
        'notes.pdf',
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: 'invalid' });
    expect(native.digest).not.toHaveBeenCalled();
    expect(native.close).toHaveBeenCalledOnce();
  });
  it('distinguishes an empty file from an unsupported file and an invalid name', async () => {
    native.readBytes.mockReturnValueOnce(new Uint8Array());
    await expect(
      prepareMobileMessageAttachment(
        'file:///private/file',
        'file.pdf',
        new AbortController().signal,
      ),
    ).rejects.toThrow('El archivo elegido está vacío o no se pudo leer.');
    native.readBytes.mockReturnValueOnce(new TextEncoder().encode('other format'));
    await expect(
      prepareMobileMessageAttachment(
        'file:///private/file',
        'file.pdf',
        new AbortController().signal,
      ),
    ).rejects.toThrow('No pudimos reconocer el contenido.');
    await expect(
      prepareMobileMessageAttachment(
        'file:///private/file',
        'folder/file.pdf',
        new AbortController().signal,
      ),
    ).rejects.toThrow('El nombre del archivo no es válido.');
  });
  it('rejects missing and oversized sources before reading their bytes', async () => {
    native.exists = false;
    await expect(
      prepareMobileMessageAttachment(
        'file:///missing',
        'notes.pdf',
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: 'invalid' });
    native.exists = true;
    native.size = 10 * 1024 * 1024 + 1;
    await expect(
      prepareMobileMessageAttachment(
        'file:///large',
        'notes.pdf',
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: 'too_large' });
    expect(native.readBytes).not.toHaveBeenCalled();
  });
  it('does not produce a prepared file after native reading is cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      prepareMobileMessageAttachment(
        'file:///private/notes.pdf',
        'notes.pdf',
        controller.signal,
      ),
    ).rejects.toMatchObject({ code: 'cancelled' });
    expect(native.digest).not.toHaveBeenCalled();
  });
});
