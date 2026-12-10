import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  createGatewayInvitationRedemption,
  invitationAppLink,
  InvitationJoinError,
  parseInvitationToken,
} from './redeemInvitation';

const serverId = '71ee01ef-ea66-4631-aa56-e8ffdc9ca65c';
const membershipId = 'c69d55f7-3b0d-4fa2-90e7-4bd6b54e693a';
const session = {
  accessToken: 'access-only-in-memory',
  tokenType: 'Bearer' as const,
  accessTokenExpiresAt: '2099-01-01T00:00:00Z',
  sessionExpiresAt: '2099-01-02T00:00:00Z',
  identity: { userId: 'user-1', sessionId: 'login-1', isStaff: false },
};

beforeEach(() => {
  clearActiveSession();
  setActiveSession(session);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  clearActiveSession();
});

it('reads the same exact bearer from Web and Android fragments', () => {
  const token = 'a'.repeat(43);
  expect(parseInvitationToken(`/invite#token=${token}`)).toBe(token);
  expect(parseInvitationToken(`discordia://invite#token=${token}`)).toBe(token);
  expect(parseInvitationToken(invitationAppLink(token))).toBe(token);
  expect(parseInvitationToken('/invite#token=short')).toBeUndefined();
  expect(
    parseInvitationToken(`/invite#token=${token}&other=1`),
  ).toBeUndefined();
});

it.each([
  [201, true],
  [200, false],
])('redeems status %i through Gateway', async (status, joined) => {
  const fetcher = vi.fn().mockResolvedValue(
    new Response(
      JSON.stringify({
        server_id: serverId,
        membership_id: membershipId,
        joined,
      }),
      { status },
    ),
  );
  const redeem = createGatewayInvitationRedemption(
    'https://gateway.test/',
    fetcher,
  );
  await expect(
    redeem('private-bearer', new AbortController().signal),
  ).resolves.toEqual({ serverId, joined });
  const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
  expect(url).toBe('https://gateway.test/api/v1/servers/invitations/redeem');
  expect(init.headers).toMatchObject({
    Authorization: 'Bearer access-only-in-memory',
  });
  expect(JSON.parse(init.body as string)).toEqual({ token: 'private-bearer' });
});

it('keeps invalid and banned outcomes indistinguishable', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValue(new Response('{}', { status: 404 }));
  const redeem = createGatewayInvitationRedemption(
    'https://gateway.test',
    fetcher,
  );
  await expect(
    redeem('private-bearer', new AbortController().signal),
  ).rejects.toMatchObject({ code: 'unavailable' });
  expect(fetcher.mock.calls[0][0]).not.toContain('private-bearer');
});

it('rejects a late result from a different login and never exposes its server', async () => {
  let finish!: (value: Response) => void;
  const fetcher = vi.fn().mockImplementation(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  const pending = createGatewayInvitationRedemption(
    'https://gateway.test',
    fetcher,
  )('private-bearer', new AbortController().signal);
  setActiveSession({
    ...session,
    identity: { ...session.identity, sessionId: 'login-2' },
  });
  finish(
    new Response(
      JSON.stringify({
        server_id: serverId,
        membership_id: membershipId,
        joined: true,
      }),
      { status: 201 },
    ),
  );
  await expect(pending).rejects.toMatchObject({ code: 'session_expired' });
});

it('treats lost responses as uncertain and checks response shape', async () => {
  const failed = createGatewayInvitationRedemption(
    'https://gateway.test',
    vi.fn().mockRejectedValue(new Error('network detail')),
  );
  await expect(
    failed('private-bearer', new AbortController().signal),
  ).rejects.toMatchObject({ code: 'uncertain' });
  const malformed = createGatewayInvitationRedemption(
    'https://gateway.test',
    vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          server_id: serverId,
          membership_id: membershipId,
          joined: false,
        }),
        { status: 201 },
      ),
    ),
  );
  await expect(
    malformed('private-bearer', new AbortController().signal),
  ).rejects.toBeInstanceOf(InvitationJoinError);
});

it.each([
  [201, true, 'unavailable'],
  [200, false, 'unavailable'],
  [201, true, 'throwing'],
  [200, false, 'throwing'],
] as const)(
  'redeems %i (joined=%s) with %s throwIfAborted',
  async (status, joined, mode) => {
    const descriptor = Object.getOwnPropertyDescriptor(
      AbortSignal.prototype,
      'throwIfAborted',
    );
    const unsupported = vi.fn(() => {
      throw new Error('Unsupported native API');
    });
    Object.defineProperty(AbortSignal.prototype, 'throwIfAborted', {
      configurable: true,
      value: mode === 'unavailable' ? undefined : unsupported,
    });
    try {
      const fetcher = vi.fn().mockResolvedValue(
        Response.json(
          {
            server_id: serverId,
            membership_id: membershipId,
            joined,
          },
          { status },
        ),
      );
      await expect(
        createGatewayInvitationRedemption('https://gateway.test', fetcher)(
          'private-bearer',
          new AbortController().signal,
        ),
      ).resolves.toEqual({ serverId, joined });
      expect(fetcher).toHaveBeenCalledOnce();
      expect(unsupported).not.toHaveBeenCalled();
    } finally {
      if (descriptor)
        Object.defineProperty(
          AbortSignal.prototype,
          'throwIfAborted',
          descriptor,
        );
      else
        delete (AbortSignal.prototype as { throwIfAborted?: unknown })
          .throwIfAborted;
    }
  },
);

it('does not dispatch a canceled attempt and releases its resources', async () => {
  vi.useFakeTimers();
  const caller = new AbortController();
  caller.abort();
  const remove = vi.spyOn(caller.signal, 'removeEventListener');
  const fetcher = vi.fn();
  await expect(
    createGatewayInvitationRedemption('https://gateway.test', fetcher)(
      'private-bearer',
      caller.signal,
    ),
  ).rejects.toMatchObject({ code: 'uncertain' });
  expect(fetcher).not.toHaveBeenCalled();
  expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  expect(vi.getTimerCount()).toBe(0);
});

it('rejects a canceled success when response parsing ignores cancellation', async () => {
  vi.useFakeTimers();
  const caller = new AbortController();
  const remove = vi.spyOn(caller.signal, 'removeEventListener');
  let finish!: (body: unknown) => void;
  const response = new Response(null, { status: 201 });
  const json = vi.spyOn(response, 'json').mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const fetcher = vi.fn().mockResolvedValue(response);
  const pending = createGatewayInvitationRedemption(
    'https://gateway.test',
    fetcher,
  )('private-bearer', caller.signal);
  await vi.waitFor(() => expect(json).toHaveBeenCalledOnce());
  caller.abort();
  expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
  finish({ server_id: serverId, membership_id: membershipId, joined: true });
  await expect(pending).rejects.toMatchObject({ code: 'uncertain' });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  expect(vi.getTimerCount()).toBe(0);
});

it('times out after fifteen seconds without replaying the command', async () => {
  vi.useFakeTimers();
  const caller = new AbortController();
  const remove = vi.spyOn(caller.signal, 'removeEventListener');
  let requestSignal!: AbortSignal;
  const fetcher = vi.fn().mockImplementation((_url, init: RequestInit) => {
    requestSignal = init.signal as AbortSignal;
    return new Promise<Response>((_resolve, reject) => {
      requestSignal.addEventListener(
        'abort',
        () => reject(new Error('Timeout')),
        { once: true },
      );
    });
  });
  const pending = createGatewayInvitationRedemption(
    'https://gateway.test',
    fetcher,
  )('private-bearer', caller.signal);
  const rejected = expect(pending).rejects.toMatchObject({ code: 'uncertain' });
  await vi.advanceTimersByTimeAsync(14_999);
  expect(requestSignal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await rejected;
  expect(requestSignal.aborted).toBe(true);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['logout', 'replacement'] as const)(
  'fences %s while parsing a successful response',
  async (change) => {
    let finish!: (body: unknown) => void;
    const response = new Response(null, { status: 201 });
    const json = vi.spyOn(response, 'json').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = createGatewayInvitationRedemption(
      'https://gateway.test',
      vi.fn().mockResolvedValue(response),
    )('private-bearer', new AbortController().signal);
    await vi.waitFor(() => expect(json).toHaveBeenCalledOnce());
    if (change === 'logout') clearActiveSession();
    else
      setActiveSession({
        ...session,
        identity: { ...session.identity, sessionId: 'login-2' },
      });
    finish({ server_id: serverId, membership_id: membershipId, joined: true });
    await expect(pending).rejects.toMatchObject({ code: 'session_expired' });
  },
);

it('accepts a response after access-token renewal and releases its resources', async () => {
  vi.useFakeTimers();
  const caller = new AbortController();
  const remove = vi.spyOn(caller.signal, 'removeEventListener');
  const fetcher = vi.fn().mockImplementation(async () => {
    setActiveSession({
      ...session,
      accessToken: 'renewed-access-only-in-memory',
    });
    return Response.json(
      { server_id: serverId, membership_id: membershipId, joined: true },
      { status: 201 },
    );
  });
  await expect(
    createGatewayInvitationRedemption('https://gateway.test', fetcher)(
      'private-bearer',
      caller.signal,
    ),
  ).resolves.toEqual({ serverId, joined: true });
  expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  expect(vi.getTimerCount()).toBe(0);
});
