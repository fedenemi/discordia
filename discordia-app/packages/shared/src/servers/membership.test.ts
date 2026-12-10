import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGatewayServersAdapter } from './gatewayServersAdapter';
import { MembershipOwnerError } from './membership';

const id = '10000000-0000-4000-8000-000000000001';
const membership = '20000000-0000-4000-8000-000000000001';
const wire = { server_id: id, membership_id: membership, is_owner: false };
const signal = () => new AbortController().signal;
function client() {
  const fetch = vi.fn<typeof globalThis.fetch>();
  let token = 'first-test-token';
  const adapter = createGatewayServersAdapter({
    apiBaseUrl: 'https://gateway.example.test/',
    fetch,
    getAuthorization: () => ({ accessToken: token, userId: id }),
  }).membership!;
  return {
    adapter,
    fetch,
    renew: () => {
      token = 'renewed-test-token';
    },
  };
}
afterEach(() => vi.useRealTimers());

describe('DIS-131 membership Gateway contract', () => {
  it('reads only self-membership and sends an exact bodyless DELETE with current authorization', async () => {
    const h = client();
    h.fetch
      .mockResolvedValueOnce(Response.json(wire))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect(await h.adapter.current(id, signal())).toEqual({
      serverId: id,
      membershipId: membership,
      isOwner: false,
    });
    h.renew();
    await h.adapter.leave(id, membership, signal());
    expect(h.fetch.mock.calls[0][0]).toBe(
      `https://gateway.example.test/api/v1/servers/${id}/membership`,
    );
    expect(h.fetch.mock.calls[1]).toEqual([
      `https://gateway.example.test/api/v1/servers/${id}/membership/${membership}`,
      expect.objectContaining({
        method: 'DELETE',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer renewed-test-token',
        },
      }),
    ]);
    expect(h.fetch.mock.calls[1][1]).not.toHaveProperty('body');
  });
  it('treats only GET 404 as an authoritative absent membership', async () => {
    const h = client();
    h.fetch.mockResolvedValue(new Response(null, { status: 404 }));
    expect(await h.adapter.current(id, signal())).toBeNull();
    await expect(
      h.adapter.leave(id, membership, signal()),
    ).rejects.toMatchObject({ outcomeUncertain: true });
  });
  it.each([
    null,
    { ...wire, server_id: membership },
    { ...wire, membership_id: 'wrong' },
    { ...wire, is_owner: 'false' },
  ])('rejects malformed or foreign membership %j', async (value) => {
    const h = client();
    h.fetch.mockResolvedValue(Response.json(value));
    await expect(h.adapter.current(id, signal())).rejects.toThrow(
      'membresía inesperada',
    );
  });
  it('maps owner rejection without exposing an upstream body', async () => {
    const h = client();
    h.fetch.mockResolvedValue(
      Response.json({ secret: 'private-error' }, { status: 409 }),
    );
    await expect(
      h.adapter.leave(id, membership, signal()),
    ).rejects.toBeInstanceOf(MembershipOwnerError);
  });
  it.each([401, 403, 500, 502, 503, 504])(
    'never reports success on HTTP %s',
    async (status) => {
      const h = client();
      h.fetch.mockResolvedValue(new Response(null, { status }));
      await expect(h.adapter.leave(id, membership, signal())).rejects.toThrow();
      await expect(h.adapter.current(id, signal())).rejects.toThrow();
    },
  );
  it('bounds a pending DELETE and conservatively retains uncertainty', async () => {
    vi.useFakeTimers();
    const h = client();
    h.fetch.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener('abort', () =>
            reject(new Error('aborted')),
          ),
        ),
    );
    const pending = expect(
      h.adapter.leave(id, membership, signal()),
    ).rejects.toMatchObject({ outcomeUncertain: true });
    await vi.advanceTimersByTimeAsync(15_000);
    await pending;
  });
});
