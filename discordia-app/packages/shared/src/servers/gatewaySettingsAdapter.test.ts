import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGatewaySettingsAdapter } from './gatewaySettingsAdapter';
import { serverId } from '../notifications/unreadLive.test-support';

const body = {
  server_id: serverId,
  name: 'Group',
  icon_url: null,
  banner_url: null,
  settings_version: '9007199254740993',
};
const response = (value: unknown = body, status = 200) =>
  new Response(JSON.stringify(value), { status });
function harness() {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response());
  const adapter = createGatewaySettingsAdapter({
    apiBaseUrl: 'https://gateway.test',
    getAuthorization: () => ({ accessToken: 'fixture-token' }),
    fetch,
  });
  return { fetch, adapter };
}
afterEach(() => vi.useRealTimers());
describe('Gateway settings', () => {
  it('reads through Gateway with no cache and an exact revision', async () => {
    const h = harness();
    expect((await h.adapter.readSettings(serverId)).settingsVersion).toBe(
      '9007199254740993',
    );
    expect(h.fetch).toHaveBeenCalledWith(
      `https://gateway.test/api/v1/servers/${serverId}/settings`,
      expect.objectContaining({
        method: 'GET',
        cache: 'no-store',
        headers: expect.objectContaining({
          Authorization: 'Bearer fixture-token',
        }),
      }),
    );
  });
  it('keeps omitted images distinct from explicit removal', async () => {
    const h = harness();
    await h.adapter.updateSettings(serverId, {
      settingsVersion: '7',
      name: '  Group  ',
      banner: { action: 'remove' },
    });
    expect(JSON.parse(h.fetch.mock.calls[0][1]!.body as string)).toEqual({
      settings_version: '7',
      name: 'Group',
      banner_action: 'remove',
    });
  });
  it('serializes both replacement files with actions and no manual boundary', async () => {
    const h = harness();
    const upload = {
      kind: 'web' as const,
      data: new Blob(['bytes'], { type: 'image/png' }),
      fileName: 'image.png',
      mimeType: 'image/png',
      size: 5,
    };
    await h.adapter.updateSettings(serverId, {
      settingsVersion: '7',
      icon: { action: 'replace', upload },
      banner: { action: 'replace', upload },
    });
    const init = h.fetch.mock.calls[0][1]!;
    const form = init.body as FormData;
    expect([...form.keys()]).toEqual([
      'settings_version',
      'icon_action',
      'banner_action',
      'icon',
      'banner',
    ]);
    expect(form.get('icon_action')).toBe('replace');
    expect(new Headers(init.headers).has('Content-Type')).toBe(false);
  });
  it.each([
    [403, 'denied'],
    [401, 'denied'],
    [404, 'unavailable'],
    [409, 'conflict'],
    [422, 'validation'],
    [415, 'validation'],
    [500, 'uncertain'],
    [504, 'uncertain'],
  ])('classifies HTTP %s without resending', async (status, code) => {
    const h = harness();
    h.fetch.mockResolvedValue(
      response({ detail: 'untrusted internal payload' }, status as number),
    );
    await expect(
      h.adapter.updateSettings(serverId, {
        settingsVersion: '7',
        name: 'Other',
      }),
    ).rejects.toMatchObject({ code });
    expect(h.fetch).toHaveBeenCalledTimes(1);
  });
  it.each([
    [502, 'Server settings upload failed'],
    [503, 'Server settings uploads are unavailable'],
  ])('recognizes confirmed upload rollback %s', async (status, detail) => {
    const h = harness();
    h.fetch.mockResolvedValue(response({ detail }, status));
    await expect(
      h.adapter.updateSettings(serverId, { settingsVersion: '7' }),
    ).rejects.toMatchObject({ code: 'upload' });
  });
  it.each([
    {},
    { ...body, settings_version: 7 },
    { ...body, server_id: 'different' },
  ])('treats malformed PATCH success as uncertain', async (value) => {
    const h = harness();
    h.fetch.mockResolvedValue(response(value));
    await expect(
      h.adapter.updateSettings(serverId, { settingsVersion: '7' }),
    ).rejects.toMatchObject({ code: 'uncertain' });
  });
  it('validates locally before dispatch and keeps network failures read-only recoverable', async () => {
    const h = harness();
    await expect(
      h.adapter.updateSettings(serverId, { settingsVersion: '01' }),
    ).rejects.toMatchObject({ code: 'validation' });
    expect(h.fetch).not.toHaveBeenCalled();
    h.fetch.mockRejectedValue(new Error('private transport'));
    await expect(h.adapter.readSettings(serverId)).rejects.toMatchObject({
      code: 'temporary',
    });
    await expect(
      h.adapter.updateSettings(serverId, { settingsVersion: '7' }),
    ).rejects.toMatchObject({ code: 'uncertain' });
  });
  it('bounds cancellation after dispatch without claiming rollback', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.fetch.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener('abort', () =>
            reject(new Error('abort')),
          ),
        ),
    );
    const attempt = expect(
      h.adapter.updateSettings(serverId, { settingsVersion: '7' }),
    ).rejects.toMatchObject({ code: 'uncertain' });
    await vi.advanceTimersByTimeAsync(15_000);
    await attempt;
    expect(h.fetch).toHaveBeenCalledTimes(1);
  });
});
