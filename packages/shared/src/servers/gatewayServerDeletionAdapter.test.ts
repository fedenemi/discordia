import { afterEach, expect, it, vi } from 'vitest';
import { createGatewayServersAdapter } from './gatewayServersAdapter';
import {
  normalizeDeletionConfirmation,
  parseServerDeletionOperation,
} from './serverDeletion';

// DIS-302 owner API fixtures: retain the bigint beyond JS safe integer range.
const serverId = '00000000-0000-4000-8000-000000000025';
const pending = {
  server_id: serverId,
  deletion_event_id: '00000000-0000-4000-8000-000000000302',
  access_version: '9007199254740993',
  status: 'pending',
  requested_at: '2026-10-19T21:00:00Z',
  completed_at: null,
};
const completed = {
  ...pending,
  status: 'completed',
  completed_at: '2026-10-19T21:00:08Z',
};
const signal = () => new AbortController().signal;
function harness(body: unknown = pending, status = 202) {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(new Response(JSON.stringify(body), { status }));
  const authorization = vi.fn(() => ({
    accessToken: 'test-token',
    userId: 'test-user',
  }));
  const servers = createGatewayServersAdapter({
    apiBaseUrl: 'https://gateway.test',
    fetch,
    getAuthorization: authorization,
  });
  return { fetch, authorization, deletion: servers.deletion! };
}
afterEach(() => vi.useRealTimers());

it('sends the exact owner body and reads bodyless status using current authorization', async () => {
  const h = harness();
  const operation = await h.deletion.confirm(
    serverId,
    { confirmServerName: '\u0085Study group\u0085' },
    signal(),
  );
  expect(operation).toMatchObject({
    serverId,
    status: 'pending',
    completedAt: null,
    accessVersion: '9007199254740993',
  });
  expect(h.fetch).toHaveBeenCalledWith(
    `https://gateway.test/api/v1/servers/${serverId}/deletion`,
    expect.objectContaining({
      method: 'POST',
      cache: 'no-store',
      body: JSON.stringify({ confirm_server_name: '\u0085Study group\u0085' }),
      headers: expect.objectContaining({ Authorization: 'Bearer test-token' }),
    }),
  );
  h.authorization.mockReturnValue({
    accessToken: 'renewed-token',
    userId: 'test-user',
  });
  h.fetch.mockResolvedValue(
    new Response(JSON.stringify(completed), { status: 200 }),
  );
  expect(await h.deletion.status(serverId, signal())).toMatchObject({
    status: 'completed',
    completedAt: completed.completed_at,
  });
  const init = h.fetch.mock.calls[1][1]!;
  expect(init).toMatchObject({
    method: 'GET',
    cache: 'no-store',
    headers: expect.objectContaining({ Authorization: 'Bearer renewed-token' }),
  });
  expect(init.body).toBeUndefined();
});

it.each([
  ['', null],
  [' ', null],
  ['\0Study group', null],
  ['x'.repeat(101), null],
  [' '.repeat(99) + 'ab', null],
  ['\u0085Study group\u0085', 'Study group'],
  ['\u001cGroup\u001f', 'Group'],
  ['\ufeffGroup', null],
  ['A\tB', null],
  ['A\u00a0B', null],
  ['😀'.repeat(100), '😀'.repeat(100)],
  ['E\u0301', 'E\u0301'],
  ['É', 'É'],
  ['a  B', 'a  B'],
])('mirrors owner confirmation semantics for %j', (value, expected) => {
  expect(normalizeDeletionConfirmation(value)).toBe(expected);
});

it.each([
  { server_id: '00000000-0000-4000-8000-000000000099' },
  { deletion_event_id: 'invalid' },
  { access_version: 9007199254740992 },
  { access_version: '01' },
  { access_version: '0' },
  { access_version: '9223372036854775808' },
  { access_version: '+1' },
  { access_version: ' 1' },
  { status: 'done' },
  { completed_at: completed.completed_at },
  { status: 'completed' },
  { status: 'completed', completed_at: '2026-10-19T20:59:59Z' },
  { requested_at: '2026-02-30T00:00:00Z' },
  { requested_at: '2026-10-19T21:00:00' },
  { requested_at: '2026-10-19T21:00:00+01:00' },
  { extra: true },
])('rejects malformed operation %j as uncertain', async (change) => {
  const h = harness({ ...pending, ...change });
  await expect(
    h.deletion.confirm(
      serverId,
      { confirmServerName: 'Study group' },
      signal(),
    ),
  ).rejects.toMatchObject({ code: 'outcome_uncertain' });
});

it('rejects missing fields and sub-millisecond completion inversion', () => {
  const { completed_at: _omitted, ...missing } = pending;
  expect(() => parseServerDeletionOperation(missing, serverId)).toThrow();
  expect(() =>
    parseServerDeletionOperation(
      {
        ...completed,
        requested_at: '2026-10-19T21:00:00.000002Z',
        completed_at: '2026-10-19T21:00:00.000001Z',
      },
      serverId,
    ),
  ).toThrow();
});

it.each([
  [403, 'Current owner required', 'owner_required'],
  [404, 'Server not found', 'server_unavailable'],
  [404, 'Server deletion not found', 'server_unavailable'],
  [409, 'Server name confirmation does not match', 'invalid_confirmation'],
  [422, 'private validation detail', 'invalid_confirmation'],
  [401, 'private identity detail', 'session_expired'],
  [403, 'private unexpected detail', 'outcome_uncertain'],
  [500, 'private exception', 'outcome_uncertain'],
  [200, 'unexpected status', 'outcome_uncertain'],
])('maps POST %i safely', async (status, detail, code) => {
  const h = harness({ detail }, status);
  await expect(
    h.deletion.confirm(
      serverId,
      { confirmServerName: 'Study group' },
      signal(),
    ),
  ).rejects.toMatchObject({ code });
  try {
    await h.deletion.confirm(
      serverId,
      { confirmServerName: 'Study group' },
      signal(),
    );
  } catch (error) {
    expect(String(error)).not.toContain(detail);
  }
});

it.each([404, 403, 500, 202])(
  'keeps GET %i unavailable rather than inferring deletion',
  async (status) => {
    const h = harness({ detail: 'Server deletion not found' }, status);
    await expect(h.deletion.status(serverId, signal())).rejects.toMatchObject({
      code: 'recovery_unavailable',
    });
  },
);

it('does not send invalid confirmation or an already aborted command', async () => {
  const h = harness();
  await expect(
    h.deletion.confirm(serverId, { confirmServerName: '' }, signal()),
  ).rejects.toMatchObject({ code: 'invalid_confirmation' });
  const controller = new AbortController();
  controller.abort();
  await expect(
    h.deletion.confirm(
      serverId,
      { confirmServerName: 'Study group' },
      controller.signal,
    ),
  ).rejects.toMatchObject({ code: 'outcome_uncertain' });
  expect(h.fetch).not.toHaveBeenCalled();
});

it.each(['fetch', 'body'])(
  'bounds ignored-abort %s work including decoding',
  async (stage) => {
    vi.useFakeTimers();
    const h = harness();
    const never = new Promise<never>(() => {});
    if (stage === 'fetch') h.fetch.mockReturnValue(never);
    else {
      const response = new Response('{}', { status: 202 });
      vi.spyOn(response, 'json').mockReturnValue(never);
      h.fetch.mockResolvedValue(response);
    }
    const result = h.deletion.confirm(
      serverId,
      { confirmServerName: 'Study group' },
      signal(),
    );
    const assertion = expect(result).rejects.toMatchObject({
      code: 'outcome_uncertain',
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
    expect(h.fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  },
);

it('cancels a pending GET and safely handles network/malformed decoding failures', async () => {
  const h = harness();
  h.fetch.mockImplementation(
    (_url, init) =>
      new Promise((_resolve, reject) =>
        init!.signal!.addEventListener('abort', () =>
          reject(new Error('private failure')),
        ),
      ),
  );
  const controller = new AbortController();
  const result = h.deletion.status(serverId, controller.signal);
  controller.abort();
  await expect(result).rejects.toMatchObject({ code: 'recovery_unavailable' });
  h.fetch.mockResolvedValue(new Response('not json', { status: 202 }));
  await expect(
    h.deletion.confirm(
      serverId,
      { confirmServerName: 'Study group' },
      signal(),
    ),
  ).rejects.toMatchObject({ code: 'outcome_uncertain' });
});

it('reports a missing session before any request', async () => {
  const fetch = vi.fn();
  const adapter = createGatewayServersAdapter({
    apiBaseUrl: 'https://gateway.test',
    fetch,
    getAuthorization: () => undefined,
  });
  await expect(
    adapter.deletion!.status(serverId, signal()),
  ).rejects.toMatchObject({ code: 'session_expired' });
  expect(fetch).not.toHaveBeenCalled();
});
