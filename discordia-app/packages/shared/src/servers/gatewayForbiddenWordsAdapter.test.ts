import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGatewayServersAdapter } from './gatewayServersAdapter';
import { createGatewayForbiddenWordsAdapter } from './gatewayForbiddenWordsAdapter';
import { deferred, serverId } from '../notifications/unreadLive.test-support';
const wire = {
  server_id: serverId,
  words: ['sol'],
  forbidden_words_version: '9007199254740993',
};
const authorization = () => ({
  accessToken: 'test-memory-token',
  userId: 'test-user',
});
function fixture() {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(new Response(JSON.stringify(wire)));
  const adapter = createGatewayForbiddenWordsAdapter({
    apiBaseUrl: 'https://gateway.test/',
    getAuthorization: authorization,
    fetch,
  });
  return { adapter, fetch };
}
afterEach(() => vi.useRealTimers());
describe('Gateway forbidden words adapter', () => {
  it('is composed in the existing Servers adapter and sends complete versioned replacements', async () => {
    const h = fixture();
    const servers = createGatewayServersAdapter({
      apiBaseUrl: 'https://gateway.test',
      getAuthorization: authorization,
      fetch: h.fetch,
    });
    expect(servers.forbiddenWords).toBeDefined();
    await servers.forbiddenWords!.replace(serverId, {
      words: ['SOL'],
      version: wire.forbidden_words_version,
    });
    expect(h.fetch).toHaveBeenCalledWith(
      `https://gateway.test/api/v1/servers/${serverId}/forbidden-words`,
      expect.objectContaining({
        method: 'PUT',
        cache: 'no-store',
        body: JSON.stringify({
          words: ['SOL'],
          forbidden_words_version: wire.forbidden_words_version,
        }),
        headers: expect.objectContaining({
          Authorization: 'Bearer test-memory-token',
        }),
      }),
    );
  });
  it('reads without a request body or persistent cache', async () => {
    const h = fixture();
    expect(await h.adapter.read(serverId)).toMatchObject({
      version: wire.forbidden_words_version,
      words: ['sol'],
    });
    expect(h.fetch.mock.calls[0][1]).toMatchObject({
      method: 'GET',
      cache: 'no-store',
    });
    expect(h.fetch.mock.calls[0][1]?.body).toBeUndefined();
  });
  it.each([
    [401, 'denied'],
    [403, 'denied'],
    [404, 'unavailable'],
    [409, 'conflict'],
    [422, 'validation'],
    [500, 'uncertain'],
    [502, 'uncertain'],
    [503, 'uncertain'],
  ])(
    'maps PUT %s to safe %s without exposing upstream bodies',
    async (status, code) => {
      const h = fixture();
      h.fetch.mockResolvedValue(
        new Response('private upstream detail', { status: status as number }),
      );
      await expect(
        h.adapter.replace(serverId, { words: [], version: '1' }),
      ).rejects.toMatchObject({ code });
      expect(h.fetch).toHaveBeenCalledOnce();
    },
  );
  it('validates before dispatch, including a cancelled request and absent session', async () => {
    const h = fixture();
    await expect(h.adapter.read('bad')).rejects.toMatchObject({
      code: 'validation',
    });
    await expect(
      h.adapter.replace(serverId, { words: ['a b'], version: '1' }),
    ).rejects.toMatchObject({ code: 'validation' });
    const controller = new AbortController();
    controller.abort();
    await expect(
      h.adapter.replace(
        serverId,
        { words: [], version: '1' },
        controller.signal,
      ),
    ).rejects.toMatchObject({ code: 'temporary' });
    const adapter = createGatewayForbiddenWordsAdapter({
      apiBaseUrl: '',
      getAuthorization: () => undefined,
      fetch: h.fetch,
    });
    await expect(adapter.read(serverId)).rejects.toMatchObject({
      code: 'denied',
    });
    expect(h.fetch).not.toHaveBeenCalled();
  });
  it.each([true, false])(
    'does not replay a network failure or malformed response (mutation=%s)',
    async (mutation) => {
      const h = fixture();
      for (const failure of ['network', 'json', 'schema', 'old']) {
        if (failure === 'network')
          h.fetch.mockRejectedValueOnce(new Error('private error'));
        else
          h.fetch.mockResolvedValueOnce(
            new Response(
              failure === 'json'
                ? 'broken'
                : JSON.stringify(
                    failure === 'old'
                      ? { ...wire, forbidden_words_version: '1' }
                      : {},
                  ),
            ),
          );
        if (!mutation && failure === 'old') continue;
        await expect(
          mutation
            ? h.adapter.replace(serverId, {
                words: [],
                version: wire.forbidden_words_version,
              })
            : h.adapter.read(serverId),
        ).rejects.toMatchObject({ code: mutation ? 'uncertain' : 'temporary' });
      }
    },
  );
  it('keeps the deadline active through response body parsing', async () => {
    vi.useFakeTimers();
    const h = fixture();
    const body = deferred<unknown>();
    h.fetch.mockResolvedValue({
      status: 200,
      json: () => body.promise,
    } as Response);
    const result = h.adapter.replace(serverId, { words: [], version: '1' });
    const rejection = expect(result).rejects.toMatchObject({
      code: 'uncertain',
    });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(h.fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
    body.resolve(wire);
    await rejection;
  });
  it('propagates caller cancellation after dispatch without retry', async () => {
    const h = fixture();
    const controller = new AbortController();
    h.fetch.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener('abort', () =>
            reject(new Error('abort')),
          ),
        ),
    );
    const result = h.adapter.replace(
      serverId,
      { words: [], version: '1' },
      controller.signal,
    );
    const rejection = expect(result).rejects.toMatchObject({
      code: 'uncertain',
    });
    controller.abort();
    await rejection;
    expect(h.fetch).toHaveBeenCalledOnce();
  });
});
