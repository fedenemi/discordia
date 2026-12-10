import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { deferred, session } from './unreadLive.test-support';
import {
  createGatewayPushNotificationsAdapter,
  deletePushDeviceBeforeLogout,
  parsePushNotificationTarget,
  PushNotificationsError,
  type PushNotificationsAdapter,
} from './pushNotifications';

const installation = '78000000-0000-4000-8000-0000000000ab';
const ids = {
  server: '78000000-0000-4000-8000-0000000000a1',
  channel: '78000000-0000-4000-8000-000000000002',
  message: '78000000-0000-4000-8000-000000000003',
  conversation: '78000000-0000-4000-8000-000000000004',
  author: '78000000-0000-4000-8000-000000000005',
};
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status });
const empty = (status = 204) => new Response(null, { status });

function adapterWith(fetcher: typeof fetch) {
  return createGatewayPushNotificationsAdapter({
    apiBaseUrl: 'https://gateway.test/',
    fetch: fetcher,
  });
}
const signal = () => new AbortController().signal;

beforeEach(() => setActiveSession(session));
afterEach(clearActiveSession);

describe('Gateway push adapter', () => {
  it('reads and writes the account switch through the Notifications prefix', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ push_enabled: true, extra: 1 }))
      .mockResolvedValueOnce(json({ push_enabled: false }));
    const adapter = adapterWith(fetcher);
    await expect(adapter.readSettings(signal())).resolves.toEqual({
      pushEnabled: true,
    });
    await expect(adapter.writeSettings(false, signal())).resolves.toEqual({
      pushEnabled: false,
    });
    expect(fetcher.mock.calls[0][0]).toBe(
      'https://gateway.test/api/v1/notifications/push/settings',
    );
    expect(fetcher.mock.calls[0][1]).toMatchObject({
      method: 'GET',
      cache: 'no-store',
      headers: { Authorization: `Bearer ${session.accessToken}` },
    });
    expect(fetcher.mock.calls[1][1]).toMatchObject({
      method: 'PUT',
      body: '{"push_enabled":false}',
      headers: { 'Content-Type': 'application/json' },
    });
  });

  it('calls fetch without a receiver, as a browser requires', async () => {
    const receivers: unknown[] = [];
    const fetcher = function (this: unknown) {
      receivers.push(this);
      return Promise.resolve(json({ push_enabled: true }));
    } as typeof fetch;
    await adapterWith(fetcher).readSettings(signal());
    expect(receivers).toEqual([undefined]);
  });

  it('registers and deletes one installation with the contract body', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(empty());
    const adapter = adapterWith(fetcher);
    await adapter.registerDevice(installation, 'web', 'fcm:token-1', signal());
    await adapter.deleteDevice(installation, signal());
    const path = `https://gateway.test/api/v1/notifications/push/devices/${installation}`;
    expect(fetcher.mock.calls[0][0]).toBe(path);
    expect(fetcher.mock.calls[0][1]).toMatchObject({
      method: 'PUT',
      body: '{"platform":"web","token":"fcm:token-1"}',
    });
    expect(fetcher.mock.calls[1][0]).toBe(path);
    expect(fetcher.mock.calls[1][1]).toMatchObject({ method: 'DELETE' });
    expect(fetcher.mock.calls[1][1]).not.toHaveProperty('body');
  });

  it.each([
    ['not-a-uuid', 'android', 'token'],
    [installation.toUpperCase(), 'android', 'token'],
    [installation, 'ios', 'token'],
    [installation, 'android', ''],
    [installation, 'android', 'has space'],
    [installation, 'android', 'x'.repeat(4097)],
  ])(
    'rejects %s / %s before sending an invalid registration',
    async (id, platform, token) => {
      const fetcher = vi.fn<typeof fetch>();
      await expect(
        adapterWith(fetcher).registerDevice(
          id,
          platform as 'android',
          token,
          signal(),
        ),
      ).rejects.toMatchObject({ code: 'invalid_request' });
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it.each([
    [404, 'unavailable'],
    [401, 'session_expired'],
    [400, 'invalid_request'],
    [503, 'request_failed'],
    [200, 'request_failed'],
  ])('maps device status %i to %s', async (status, code) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(empty(status));
    await expect(
      adapterWith(fetcher).deleteDevice(installation, signal()),
    ).rejects.toMatchObject({ code });
  });

  it.each([
    ['{"push_enabled":"true"}'],
    ['[]'],
    ['not json'],
    [`{"push_enabled":true,"pad":"${'x'.repeat(5000)}"}`],
  ])('rejects malformed settings %#', async (body) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(body, { status: 200 }));
    await expect(
      adapterWith(fetcher).readSettings(signal()),
    ).rejects.toMatchObject({ code: 'unexpected_response' });
  });

  it('requires a session and fences responses from a replaced login', async () => {
    const fetcher = vi.fn<typeof fetch>();
    clearActiveSession();
    await expect(
      adapterWith(fetcher).readSettings(signal()),
    ).rejects.toMatchObject({ code: 'session_expired' });
    expect(fetcher).not.toHaveBeenCalled();

    setActiveSession(session);
    const pending = deferred<Response>();
    fetcher.mockReturnValueOnce(pending.promise);
    const read = adapterWith(fetcher).readSettings(signal());
    setActiveSession({
      ...session,
      identity: {
        ...session.identity,
        sessionId: '13000000-0000-4000-8000-000000000002',
      },
    });
    pending.resolve(json({ push_enabled: true }));
    await expect(read).rejects.toMatchObject({ code: 'session_expired' });
  });

  it('maps cancellation and transport failure to a retryable error', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation((_url, init) =>
        init?.signal?.aborted
          ? Promise.reject(new DOMException('aborted', 'AbortError'))
          : Promise.reject(new TypeError('offline')),
      );
    const adapter = adapterWith(fetcher);
    await expect(adapter.readSettings(controller.signal)).rejects.toMatchObject(
      { code: 'request_failed' },
    );
    await expect(adapter.readSettings(signal())).rejects.toBeInstanceOf(
      PushNotificationsError,
    );
  });
});

describe('push targets', () => {
  it('parses mention and direct-message data into navigation targets', () => {
    expect(
      parsePushNotificationTarget({
        type: 'mention',
        server_id: ids.server,
        channel_id: ids.channel,
        message_id: ids.message,
        title: 'Discordia',
      }),
    ).toEqual({
      kind: 'mention',
      serverId: ids.server,
      channelId: ids.channel,
      messageId: ids.message,
    });
    expect(
      parsePushNotificationTarget({
        type: 'direct_message',
        conversation_id: ids.conversation,
        author_id: ids.author,
        message_id: ids.message,
      }),
    ).toEqual({
      kind: 'direct_message',
      conversationId: ids.conversation,
      authorId: ids.author,
      messageId: ids.message,
    });
  });

  it('parses a ringing call and the notice that replaces it', () => {
    const call = {
      call_id: ids.message,
      conversation_id: ids.conversation,
      caller_id: ids.author,
    };
    const target = {
      kind: 'call',
      callId: ids.message,
      conversationId: ids.conversation,
      callerId: ids.author,
    };
    expect(parsePushNotificationTarget({ type: 'call', ...call })).toEqual({
      ...target,
      ended: false,
    });
    expect(
      parsePushNotificationTarget({
        type: 'call_ended',
        outcome: 'no_answer',
        body: 'Llamada perdida',
        ...call,
      }),
    ).toEqual({ ...target, ended: true });
  });

  it.each([
    undefined,
    null,
    'mention',
    [],
    { type: 'call', call_id: ids.message, conversation_id: ids.conversation },
    {
      type: 'call_ended',
      call_id: ids.message,
      conversation_id: ids.conversation,
      caller_id: ids.server.toUpperCase(),
    },
    {
      type: 'call_started',
      call_id: ids.message,
      conversation_id: ids.conversation,
      caller_id: ids.author,
    },
    { type: 'mention', server_id: ids.server, channel_id: ids.channel },
    {
      type: 'mention',
      server_id: ids.server.toUpperCase(),
      channel_id: ids.channel,
      message_id: ids.message,
    },
    {
      type: 'direct_message',
      conversation_id: ids.conversation,
      author_id: '../profile',
      message_id: ids.message,
    },
    {
      type: 'channel_activity',
      server_id: ids.server,
      channel_id: ids.channel,
      message_id: ids.message,
    },
  ])('ignores invalid data %#', (data) => {
    expect(parsePushNotificationTarget(data)).toBeUndefined();
  });
});

describe('logout unregistration', () => {
  const adapter = (deleteDevice: PushNotificationsAdapter['deleteDevice']) =>
    ({ deleteDevice }) as unknown as PushNotificationsAdapter;

  it('deletes the installation and never rejects', async () => {
    const remove = vi.fn().mockRejectedValue(new Error('offline'));
    await expect(
      deletePushDeviceBeforeLogout(adapter(remove), installation),
    ).resolves.toBeUndefined();
    expect(remove).toHaveBeenCalledWith(installation, expect.any(AbortSignal));
  });

  it('bounds a slow Notifications response', async () => {
    vi.useFakeTimers();
    try {
      let aborted: AbortSignal | undefined;
      const remove = vi.fn(
        (_id: string, abort: AbortSignal) =>
          new Promise<void>((_resolve, reject) => {
            aborted = abort;
            abort.addEventListener('abort', () => reject(new Error('timeout')));
          }),
      );
      const done = deletePushDeviceBeforeLogout(
        adapter(remove),
        installation,
        3000,
      );
      await vi.advanceTimersByTimeAsync(3000);
      await expect(done).resolves.toBeUndefined();
      expect(aborted?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips work without an installation or session', async () => {
    const remove = vi.fn();
    await deletePushDeviceBeforeLogout(adapter(remove), undefined);
    clearActiveSession();
    await deletePushDeviceBeforeLogout(adapter(remove), installation);
    expect(remove).not.toHaveBeenCalled();
  });
});
