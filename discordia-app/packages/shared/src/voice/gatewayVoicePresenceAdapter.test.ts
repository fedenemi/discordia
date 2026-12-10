import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { createGatewayVoicePresenceAdapter } from './gatewayVoicePresenceAdapter';
import type { VoiceChannelPresence } from './voicePresence';

const id = (index: number) =>
  `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const session = {
  accessToken: 'test-access',
  tokenType: 'Bearer' as const,
  accessTokenExpiresAt: '2099-01-01T00:00:00Z',
  sessionExpiresAt: '2099-01-08T00:00:00Z',
  identity: { userId: id(1), sessionId: id(2), isStaff: false },
};
class Socket extends EventTarget {
  sent: Record<string, unknown>[] = [];
  close = vi.fn();
  send(raw: string) {
    this.sent.push(JSON.parse(raw));
  }
  emit(value: unknown) {
    this.dispatchEvent(
      new MessageEvent('message', { data: JSON.stringify(value) }),
    );
  }
}
let fetcher: ReturnType<typeof vi.fn>;
const controllers: AbortController[] = [];
beforeEach(() => {
  setActiveSession(session);
  fetcher = vi
    .fn()
    .mockResolvedValue(
      new Response(JSON.stringify([{ user_id: id(1), name: 'Ana' }])),
    );
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => {
  controllers.splice(0).forEach((c) => c.abort());
  clearActiveSession();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function watch(channelIds = [id(3), id(4)]) {
  const socket = new Socket();
  const open = vi.fn(() => socket as unknown as WebSocket);
  const controller = new AbortController();
  controllers.push(controller);
  const onChannel = vi.fn<(id: string, value: VoiceChannelPresence) => void>();
  const onDisconnected = vi.fn();
  const refreshSession = vi.fn().mockResolvedValue(undefined);
  const metadata = createGatewayVoicePresenceAdapter(
    'https://gateway.test',
    open,
  ).watch({
    serverId: id(5),
    channelIds,
    signal: controller.signal,
    onChannel,
    onDisconnected,
    refreshSession,
  });
  socket.emit({ type: 'connected' });
  function roster(
    channelId = id(3),
    participants: {
      participant_id: string;
      user_id: string;
      muted?: boolean;
      deafened?: boolean;
    }[] = [{ participant_id: id(6), user_id: id(1) }],
    initial = true,
  ) {
    socket.emit({
      type: 'voice_presence',
      server_id: id(5),
      channel_id: channelId,
      participants,
      ...(initial
        ? {
            request_id: socket.sent.find(
              (frame) => frame.channel_id === channelId,
            )?.request_id,
          }
        : {}),
    });
  }
  return {
    socket,
    open,
    controller,
    onChannel,
    onDisconnected,
    refreshSession,
    roster,
    metadata,
  };
}
const flush = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('Gateway voice observation', () => {
  it('keeps voice observation alive across unrelated DM and private-call session frames', () => {
    const view = watch([id(3)]);
    const ready = [
      { type: 'dm.ready.v1' },
      { type: 'call.ready.v1', endpoint_id: id(9) },
    ];
    ready.forEach((event) => view.socket.emit(event));
    view.roster(id(3), []);
    expect(view.onChannel).toHaveBeenLastCalledWith(id(3), {
      status: 'ready',
      participants: [],
    });
    ready.forEach((event) => view.socket.emit(event));
    expect(view.onDisconnected).not.toHaveBeenCalled();
    expect(view.socket.close).not.toHaveBeenCalled();
    expect(view.socket.sent.map((frame) => frame.type)).toEqual([
      'voice_watch',
    ]);
  });

  it('watches channels without joining or signaling and resolves user IDs to names', async () => {
    const view = watch();
    expect(view.open).toHaveBeenCalledWith(
      'wss://gateway.test/ws',
      'test-access',
    );
    expect(view.socket.sent.map((frame) => frame.type)).toEqual([
      'voice_watch',
      'voice_watch',
    ]);
    view.roster();
    await flush();
    expect(view.onChannel).toHaveBeenLastCalledWith(id(3), {
      status: 'ready',
      namesError: false,
      participants: [
        {
          participant_id: id(6),
          user_id: id(1),
          displayName: 'Ana',
          avatarUrl: null,
        },
      ],
    });
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({
      user_ids: [id(1)],
    });
    view.roster();
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(1);
    view.roster(id(3), [], false);
    expect(view.onChannel).toHaveBeenLastCalledWith(id(3), {
      status: 'ready',
      participants: [],
    });
  });

  it('preserves separate participants sharing one account and handles missing names', async () => {
    fetcher.mockResolvedValue(new Response('[]'));
    const view = watch();
    view.roster(id(3), [
      { participant_id: id(6), user_id: id(1) },
      { participant_id: id(7), user_id: id(1) },
    ]);
    await flush();
    const state = view.onChannel.mock.calls.at(-1)?.[1];
    expect(state?.participants.map((p) => p.displayName)).toEqual([
      'Participante sin nombre',
      'Participante sin nombre',
    ]);
    expect(JSON.parse(fetcher.mock.calls[0][1].body).user_ids).toEqual([id(1)]);
  });

  it('marks names still being looked up instead of calling them nameless', async () => {
    fetcher.mockImplementation(() => new Promise(() => undefined));
    const view = watch();
    view.roster(id(3), [{ participant_id: id(6), user_id: id(1) }]);
    await flush();
    const state = view.onChannel.mock.calls.at(-1)?.[1];
    expect(state?.status).toBe('loading');
    expect(state?.participants[0]).toMatchObject({
      displayName: 'Participante',
      namePending: true,
    });
  });

  it('cancels late names after permission withdrawal without ending other watches', async () => {
    let resolve!: (value: Response) => void;
    fetcher.mockImplementation(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        }),
    );
    const view = watch();
    view.roster();
    await flush();
    const signal = fetcher.mock.calls[0][1].signal;
    view.socket.emit({
      type: 'voice_unwatched',
      server_id: id(5),
      channel_id: id(3),
      reason: 'access_revoked',
    });
    expect(signal.aborted).toBe(true);
    resolve(new Response(JSON.stringify([{ user_id: id(1), name: 'Late' }])));
    await flush();
    expect(view.onChannel).toHaveBeenLastCalledWith(id(3), {
      status: 'unavailable',
      participants: [],
    });
    expect(view.socket.close).not.toHaveBeenCalled();
    view.roster(id(4), []);
    expect(view.onChannel).toHaveBeenLastCalledWith(id(4), {
      status: 'ready',
      participants: [],
    });
  });

  it('clears rosters on disconnect and does not apply events after disposal', async () => {
    const view = watch();
    view.roster();
    await flush();
    view.socket.dispatchEvent(new Event('close'));
    expect(view.onChannel).toHaveBeenLastCalledWith(id(4), {
      status: 'error',
      participants: [],
    });
    expect(view.onDisconnected).toHaveBeenCalledTimes(1);
    view.onChannel.mockClear();
    view.roster();
    expect(view.onChannel).not.toHaveBeenCalled();
  });

  it('rejects a channel-specific denial and ignores foreign server rosters', () => {
    const view = watch();
    view.socket.emit({
      type: 'error',
      request_id: view.socket.sent[0].request_id,
      code: 'voice_forbidden',
    });
    expect(view.onChannel).toHaveBeenLastCalledWith(id(3), {
      status: 'unavailable',
      participants: [],
    });
    view.onChannel.mockClear();
    view.socket.emit({
      type: 'voice_presence',
      server_id: id(9),
      channel_id: id(4),
      participants: [],
    });
    expect(view.onChannel).not.toHaveBeenCalled();
  });

  it('times out missing admission and reports safe name failures', async () => {
    fetcher.mockResolvedValue(new Response('{}', { status: 503 }));
    const view = watch();
    view.roster(id(4), []);
    view.roster();
    await flush();
    const states = new Map(view.onChannel.mock.calls);
    expect(states.get(id(3))?.namesError).toBe(true);
    expect(states.get(id(4))?.namesError).toBe(false);
    vi.useFakeTimers();
    const stalled = watch();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(stalled.onDisconnected).toHaveBeenCalledTimes(1);
  });

  it('refreshes an expired token before a new socket and closes after abort', async () => {
    setActiveSession({
      ...session,
      accessTokenExpiresAt: '2000-01-01T00:00:00Z',
    });
    const socket = new Socket();
    const open = vi.fn(() => socket as unknown as WebSocket);
    const controller = new AbortController();
    controllers.push(controller);
    const refreshSession = vi.fn(async () => {
      setActiveSession({ ...session, accessToken: 'new-access' });
    });
    createGatewayVoicePresenceAdapter('https://gateway.test', open).watch({
      serverId: id(5),
      channelIds: [id(3)],
      signal: controller.signal,
      onChannel: vi.fn(),
      onDisconnected: vi.fn(),
      refreshSession,
    });
    await flush();
    expect(open).toHaveBeenCalledWith('wss://gateway.test/ws', 'new-access');
    controller.abort();
    expect(socket.close).toHaveBeenCalledTimes(1);
  });
});

it('updates microphone state without reloading names, even during the name lookup', async () => {
  let resolve!: (value: Response) => void;
  fetcher.mockImplementation(
    () =>
      new Promise<Response>((done) => {
        resolve = done;
      }),
  );
  const view = watch();
  view.roster(id(3), [{ participant_id: id(6), user_id: id(1), muted: false }]);
  view.roster(
    id(3),
    [{ participant_id: id(6), user_id: id(1), muted: true }],
    false,
  );
  expect(view.onChannel.mock.calls.at(-1)?.[1].participants[0].muted).toBe(
    true,
  );
  await flush();
  expect(fetcher).toHaveBeenCalledTimes(1);
  resolve(new Response(JSON.stringify([{ user_id: id(1), name: 'Ana' }])));
  await flush();
  expect(view.onChannel.mock.calls.at(-1)?.[1]).toMatchObject({
    status: 'ready',
    participants: [{ displayName: 'Ana', muted: true }],
  });
  view.roster(
    id(3),
    [{ participant_id: id(6), user_id: id(1), muted: false }],
    false,
  );
  expect(view.onChannel.mock.calls.at(-1)?.[1]).toMatchObject({
    status: 'ready',
    participants: [{ displayName: 'Ana', muted: false }],
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('shares summary batches across watched channels and refreshes without another watch', async () => {
  fetcher.mockImplementation(
    async () =>
      new Response(
        JSON.stringify([
          {
            user_id: id(1),
            name: 'Ana',
            avatar: 'https://images.test/ana.png',
          },
        ]),
      ),
  );
  const view = watch();
  view.roster(id(3));
  view.roster(id(4), [{ participant_id: id(7), user_id: id(1) }]);
  await flush();
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(view.onChannel.mock.calls.at(-1)?.[1].participants[0].avatarUrl).toBe(
    'https://images.test/ana.png',
  );
  fetcher.mockImplementation(
    async () =>
      new Response(
        JSON.stringify([{ user_id: id(1), name: 'Renamed', avatar: null }]),
      ),
  );
  view.metadata?.refreshProfiles();
  view.metadata?.refreshProfiles();
  await flush();
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(view.open).toHaveBeenCalledTimes(1);
  expect(view.socket.sent).toHaveLength(2);
  expect(view.onChannel.mock.calls.at(-1)?.[1].participants[0]).toMatchObject({
    displayName: 'Renamed',
    avatarUrl: null,
  });
  fetcher.mockImplementation(async () => new Response('[]'));
  view.metadata?.refreshProfiles();
  await flush();
  expect(view.onChannel.mock.calls.at(-1)?.[1].participants[0]).toMatchObject({
    displayName: 'Participante sin nombre',
    avatarUrl: null,
  });
});

it('coalesces an in-flight voice refresh and lets a committed edit supersede its response', async () => {
  fetcher.mockImplementation(
    async () =>
      new Response(
        JSON.stringify([{ user_id: id(1), name: 'Ana', avatar: null }]),
      ),
  );
  const view = watch();
  view.roster();
  await flush();
  let obsolete!: (response: Response) => void;
  fetcher.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        obsolete = resolve;
      }),
  );
  view.metadata?.refreshProfiles();
  await flush();
  view.metadata?.refreshProfiles();
  await flush();
  expect(fetcher).toHaveBeenCalledTimes(2);
  fetcher.mockImplementationOnce(
    async () =>
      new Response(
        JSON.stringify([{ user_id: id(1), name: 'Saved', avatar: null }]),
      ),
  );
  view.metadata?.refreshProfiles(true);
  await flush();
  expect(fetcher).toHaveBeenCalledTimes(3);
  obsolete(
    new Response(
      JSON.stringify([{ user_id: id(1), name: 'Stale', avatar: null }]),
    ),
  );
  await flush();
  expect(
    view.onChannel.mock.calls.at(-1)?.[1].participants[0].displayName,
  ).toBe('Saved');
  expect(view.open).toHaveBeenCalledTimes(1);
});

it('forwards deafening to observers without another watch or profile read', async () => {
  const view = watch([id(3)]);
  view.roster(id(3), [
    { participant_id: id(6), user_id: id(1), muted: false, deafened: false },
  ]);
  await flush();
  const reads = fetcher.mock.calls.length;
  const watches = view.socket.sent.length;
  view.roster(
    id(3),
    [{ participant_id: id(6), user_id: id(1), muted: true, deafened: true }],
    false,
  );
  await flush();
  expect(view.onChannel).toHaveBeenLastCalledWith(
    id(3),
    expect.objectContaining({
      participants: [
        expect.objectContaining({
          displayName: 'Ana',
          muted: true,
          deafened: true,
        }),
      ],
    }),
  );
  expect(fetcher).toHaveBeenCalledTimes(reads);
  expect(view.socket.sent).toHaveLength(watches);
});
