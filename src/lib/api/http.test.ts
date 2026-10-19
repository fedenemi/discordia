import { afterEach, describe, expect, it, vi } from 'vitest';

import { gatewayRequest } from './http';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
describe('bounded Gateway transport', () => {
  it('bounds a stalled request without retrying it', async () => {
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    const fetchMock = vi.fn(
      (_url, options) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () => reject(options.signal.reason));
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const request = gatewayRequest('/v1/servers/test');
    controller.abort(new DOMException('deadline', 'TimeoutError'));
    await expect(request).rejects.toMatchObject({ code: 'connection_failed', status: 0 });
    expect(timeout).toHaveBeenCalledWith(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('preserves caller cancellation rather than reporting a credential error', async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockImplementation((_url, options) => Promise.reject(options.signal.reason)),
    );
    controller.abort();
    await expect(
      gatewayRequest('/v1/servers/test', { signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'request_cancelled', status: 0 });
  });
  it('does not expose an upstream HTML error page', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(new Response('<html>private failure</html>', { status: 502 })),
    );
    await expect(gatewayRequest('/v1/servers/test')).rejects.toMatchObject({
      message: 'request_failed',
      status: 502,
    });
  });
});
