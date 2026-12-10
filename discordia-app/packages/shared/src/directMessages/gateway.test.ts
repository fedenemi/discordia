import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession } from '../auth/activeSession';
import { createGatewayDirectAdapter } from './gateway';
import {
  deferred,
  id,
  login,
  me,
  peer,
  row,
  summary,
} from './fixtures.test-support';
function setup(body: unknown, status = 200) {
  const fetcher = vi.fn<typeof fetch>(
    async () => new Response(JSON.stringify(body), { status }),
  );
  const adapter = createGatewayDirectAdapter(
    'https://gateway.test',
    vi.fn(),
    fetcher as typeof fetch,
  );
  return { adapter, fetcher, signal: new AbortController().signal };
}
beforeEach(() => login());
afterEach(() => clearActiveSession());
describe('private Gateway reads', () => {
  it('reads paginated participant-scoped conversations without caching', async () => {
    const f = setup({ items: [summary()], next_cursor: summary().id });
    await expect(f.adapter.list(f.signal)).resolves.toMatchObject({
      items: [summary()],
    });
    expect(f.fetcher).toHaveBeenCalledWith(
      'https://gateway.test/api/v1/messages/direct-conversations?limit=50',
      expect.objectContaining({
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer test-access',
        },
      }),
    );
  });
  it('treats recipient 404 as provisional without creating a pair', async () => {
    const f = setup({}, 404);
    await expect(f.adapter.withRecipient(peer, f.signal)).resolves.toBeNull();
    expect(f.fetcher.mock.calls[0][0]).toContain(`/with/${peer}`);
    await expect(f.adapter.withRecipient(me, f.signal)).rejects.toMatchObject({
      code: 'invalid_request',
    });
  });
  it('validates participant identity and pagination anchors', async () => {
    const f = setup({
      items: [{ ...summary(), participants: [id(90), peer] }],
      next_cursor: null,
    });
    await expect(f.adapter.list(f.signal)).rejects.toThrow();
    const g = setup({ items: [summary()], next_cursor: id(99) });
    await expect(g.adapter.list(g.signal)).rejects.toThrow();
    const h = setup({ ...summary(), participants: [me, id(98)] });
    await expect(h.adapter.withRecipient(peer, h.signal)).rejects.toThrow();
  });
  it('sends and parses lossless Int64 history bounds', async () => {
    const position = '9007199254740993';
    const message = row(position);
    const f = setup({
      items: [message],
      has_more: false,
      next_cursor: null,
      through: position,
    });
    await expect(
      f.adapter.history(summary().id, f.signal, '9007199254740992', position),
    ).resolves.toMatchObject({ items: [message], through: position });
    expect(f.fetcher.mock.calls[0][0]).toContain(
      `after=9007199254740992&limit=50&through=${position}`,
    );
  });
  it.each([
    { items: [row('2')], has_more: false, next_cursor: null, through: '2' },
    { items: [row()], has_more: false, next_cursor: null, through: '2' },
    { items: [row()], has_more: true, next_cursor: '0', through: '2' },
    {
      items: [{ ...row(), conversation_id: id(90) }],
      has_more: false,
      next_cursor: null,
      through: '1',
    },
  ])('rejects gaps and malformed page contracts', async (body) => {
    const f = setup(body);
    await expect(f.adapter.history(summary().id, f.signal)).rejects.toThrow();
  });
  it('rejects changed through and canceled or replaced sessions including body reads', async () => {
    const f = setup({
      items: [row()],
      has_more: false,
      next_cursor: null,
      through: '1',
    });
    await expect(
      f.adapter.history(summary().id, f.signal, '0', '2'),
    ).rejects.toThrow();
    const body = deferred<unknown>();
    const response = { status: 200, json: () => body.promise };
    f.fetcher.mockResolvedValueOnce(response as Response);
    const pending = f.adapter.list(f.signal);
    await Promise.resolve();
    login(id(80));
    body.resolve({ items: [summary()], next_cursor: null });
    await expect(pending).rejects.toMatchObject({ code: 'connection' });
    const controller = new AbortController();
    controller.abort();
    await expect(f.adapter.list(controller.signal)).rejects.toThrow();
  });
  it.each([401, 403, 500])(
    'returns safe errors for HTTP %s',
    async (status) => {
      const f = setup({ detail: 'private diagnostic' }, status);
      await expect(f.adapter.list(f.signal)).rejects.toThrow(
        'No pudimos completar',
      );
    },
  );
});

it('calls browser fetch without binding the adapter as its receiver', async () => {
  const fetcher = function (this: unknown) {
    expect(this).toBeUndefined();
    return Promise.resolve(
      new Response(JSON.stringify({ items: [], next_cursor: null })),
    );
  };
  const adapter = createGatewayDirectAdapter(
    'https://gateway.test',
    vi.fn(),
    fetcher as typeof fetch,
  );
  await expect(adapter.list(new AbortController().signal)).resolves.toEqual({
    items: [],
    next_cursor: null,
  });
});
