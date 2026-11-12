import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  CustomEmojiError,
  parseCustomEmojiCatalog,
  validateCustomEmojiImage,
  validateCustomEmojiName,
  validateCustomEmojiUpload,
  type CustomEmojiCatalog,
  type CustomEmojiImage,
  type CustomEmojisAdapter,
} from './customEmojis';
import { createGatewayCustomEmojisAdapter } from './gatewayCustomEmojisAdapter';
import { useCustomEmojis } from './useCustomEmojis';

const id = (n: number) => `${n}1111111-1111-4111-8111-111111111111`;
const serverId = id(4);
const wireEmoji = {
  id: id(7),
  name: 'party_cat',
  image_url: 'https://cdn.test/party.png',
  created_at: '2026-11-01T00:00:00Z',
};
const wireCatalog = {
  server_id: serverId,
  capacity: 50,
  can_manage: true,
  emojis: [wireEmoji],
};
const png = (size = 10, mimeType = 'image/png'): CustomEmojiImage => ({
  kind: 'web',
  data: new Blob(['x'], { type: mimeType }),
  fileName: 'a.png',
  mimeType,
  size,
});
const session = {
  accessToken: 'token',
  tokenType: 'Bearer' as const,
  accessTokenExpiresAt: '2099-01-01T00:00:00Z',
  sessionExpiresAt: '2099-01-02T00:00:00Z',
  identity: { userId: id(1), sessionId: id(6), isStaff: false },
};
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

describe('custom emoji validation', () => {
  it('checks names, formats and the 5 MiB limit', () => {
    expect(validateCustomEmojiName('party_cat')).toBeUndefined();
    expect(validateCustomEmojiName('a')).toBeDefined();
    expect(validateCustomEmojiName('con espacio')).toBeDefined();
    expect(validateCustomEmojiName('ñandú')).toBeDefined();
    expect(validateCustomEmojiImage(png())).toBeUndefined();
    expect(validateCustomEmojiImage(png(10, 'image/gif'))).toBeUndefined();
    expect(validateCustomEmojiImage(png(10, 'image/jpeg'))).toMatch(/PNG/);
    expect(validateCustomEmojiImage(png(5 * 1024 * 1024))).toBeUndefined();
    expect(validateCustomEmojiImage(png(5 * 1024 * 1024 + 1))).toMatch(/5 MB/);
  });

  it('rejects uploads without capacity, permission or a unique name', () => {
    const catalog = parseCustomEmojiCatalog(wireCatalog, serverId);
    expect(validateCustomEmojiUpload(catalog, 'party_cat', png())).toMatch(
      /Ya existe/,
    );
    expect(validateCustomEmojiUpload(catalog, 'otro', undefined)).toMatch(
      /Elegí una imagen/,
    );
    expect(
      validateCustomEmojiUpload({ ...catalog, capacity: 1 }, 'otro', png()),
    ).toMatch(/espacios libres/);
    expect(
      validateCustomEmojiUpload(
        { ...catalog, canManage: false },
        'otro',
        png(),
      ),
    ).toMatch(/permiso/);
    expect(validateCustomEmojiUpload(catalog, 'otro', png())).toBeUndefined();
  });

  it('validates the catalog and sorts by name', () => {
    const catalog = parseCustomEmojiCatalog(
      {
        ...wireCatalog,
        emojis: [wireEmoji, { ...wireEmoji, id: id(8), name: 'aaa' }],
      },
      serverId,
    );
    expect(catalog.emojis.map((emoji) => emoji.name)).toEqual([
      'aaa',
      'party_cat',
    ]);
    expect(() => parseCustomEmojiCatalog(wireCatalog, id(9))).toThrow(
      CustomEmojiError,
    );
    expect(() =>
      parseCustomEmojiCatalog(
        {
          ...wireCatalog,
          emojis: [{ ...wireEmoji, image_url: 'javascript:x' }],
        },
        serverId,
      ),
    ).toThrow(CustomEmojiError);
  });
});

describe('Gateway custom emojis adapter', () => {
  const adapter = (fetch: typeof globalThis.fetch) =>
    createGatewayCustomEmojisAdapter({
      apiBaseUrl: 'https://gateway.test/',
      getAuthorization: () => ({ accessToken: 'token' }),
      fetch,
    });

  it('reads the catalog without caching', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json(wireCatalog));
    const catalog = await adapter(fetch).read(serverId);
    expect(catalog.emojis[0]).toMatchObject({ name: 'party_cat' });
    expect(fetch).toHaveBeenCalledWith(
      `https://gateway.test/api/v1/servers/${serverId}/emojis`,
      expect.objectContaining({ method: 'GET', cache: 'no-store' }),
    );
  });

  it('uploads exactly name and image as multipart', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(Response.json(wireEmoji, { status: 201 }));
    await expect(
      adapter(fetch).upload(serverId, 'party_cat', png()),
    ).resolves.toMatchObject({ id: id(7) });
    const body = fetch.mock.calls[0][1].body as FormData;
    expect([...body.keys()]).toEqual(['name', 'image']);
    expect(body.get('name')).toBe('party_cat');
  });

  it('rejects invalid files before dispatch', async () => {
    const fetch = vi.fn();
    await expect(
      adapter(fetch).upload(serverId, 'ok_name', png(10, 'image/jpeg')),
    ).rejects.toMatchObject({ code: 'format' });
    await expect(
      adapter(fetch).upload(serverId, 'ok_name', png(6 * 1024 * 1024)),
    ).rejects.toMatchObject({ code: 'too_large' });
    await expect(
      adapter(fetch).upload(serverId, 'x', png()),
    ).rejects.toMatchObject({ code: 'name' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [403, 'Missing required permission', 'denied'],
    [409, 'Custom emoji capacity reached', 'capacity'],
    [409, 'Custom emoji name already exists', 'duplicate'],
    [422, 'Unsupported custom emoji image format', 'format'],
    [422, 'Custom emoji image is too large', 'too_large'],
    [422, 'Invalid custom emoji image', 'invalid_image'],
    [422, 'Invalid custom emoji name', 'name'],
    [502, 'Custom emoji upload failed', 'upload'],
    [503, 'Custom emoji uploads are unavailable', 'upload_unavailable'],
    [500, 'boom', 'uncertain'],
  ])('maps %i %s to %s', async (status, detail, code) => {
    const fetch = vi
      .fn()
      .mockResolvedValue(Response.json({ detail }, { status }));
    await expect(
      adapter(fetch).upload(serverId, 'party_cat', png()),
    ).rejects.toMatchObject({ code });
  });

  it('treats a lost upload response as uncertain and a lost read as temporary', async () => {
    const fetch = vi.fn().mockRejectedValue(new TypeError('network'));
    await expect(
      adapter(fetch).upload(serverId, 'party_cat', png()),
    ).rejects.toMatchObject({ code: 'uncertain' });
    await expect(adapter(fetch).read(serverId)).rejects.toMatchObject({
      code: 'temporary',
    });
  });

  it('deletes by id and maps a missing emoji', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        Response.json({ detail: 'Custom emoji not found' }, { status: 404 }),
      );
    await adapter(fetch).remove(serverId, id(7));
    expect(fetch.mock.calls[0][0]).toBe(
      `https://gateway.test/api/v1/servers/${serverId}/emojis/${id(7)}`,
    );
    await expect(adapter(fetch).remove(serverId, id(7))).rejects.toMatchObject({
      code: 'missing',
    });
  });
});

describe('useCustomEmojis', () => {
  function fixture(catalog: CustomEmojiCatalog) {
    const fake = {
      read: vi.fn().mockResolvedValue(catalog),
      upload: vi.fn().mockResolvedValue(catalog.emojis[0]),
      remove: vi.fn().mockResolvedValue(undefined),
    } satisfies CustomEmojisAdapter;
    const hook = renderHook(() => useCustomEmojis(serverId, fake));
    return { hook, fake };
  }
  const catalog = parseCustomEmojiCatalog(wireCatalog, serverId);

  it('loads, uploads and refreshes after acknowledgement', async () => {
    const { hook, fake } = fixture(catalog);
    await waitFor(() => expect(hook.result.current.catalog).toBeDefined());
    expect(hook.result.current.canManage).toBe(true);
    let ok = false;
    await act(async () => {
      ok = await hook.result.current.upload('nuevo', png());
    });
    expect(ok).toBe(true);
    expect(fake.upload).toHaveBeenCalledWith(
      serverId,
      'nuevo',
      expect.anything(),
    );
    expect(hook.result.current.acknowledged?.kind).toBe('uploaded');
    await waitFor(() => expect(fake.read).toHaveBeenCalledTimes(2));
  });

  it('rejects invalid uploads locally without calling Servers', async () => {
    const { hook, fake } = fixture(catalog);
    await waitFor(() => expect(hook.result.current.catalog).toBeDefined());
    await act(async () => {
      await hook.result.current.upload('party_cat', png());
    });
    expect(hook.result.current.mutationError).toMatch(/Ya existe/);
    expect(fake.upload).not.toHaveBeenCalled();
  });

  it('shows server refusals and deletes only with management capability', async () => {
    const { hook, fake } = fixture(catalog);
    fake.remove.mockRejectedValueOnce(new CustomEmojiError('denied'));
    await waitFor(() => expect(hook.result.current.catalog).toBeDefined());
    await act(async () => {
      await hook.result.current.remove(catalog.emojis[0]);
    });
    expect(hook.result.current.mutationError).toMatch(/permiso/);
    const readOnly = fixture({ ...catalog, canManage: false });
    await waitFor(() =>
      expect(readOnly.hook.result.current.catalog).toBeDefined(),
    );
    await act(async () => {
      await readOnly.hook.result.current.remove(catalog.emojis[0]);
    });
    expect(readOnly.fake.remove).not.toHaveBeenCalled();
  });
});
