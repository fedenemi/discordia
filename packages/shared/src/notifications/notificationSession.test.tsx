import { act, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { start, settle } from './notificationSession.test-support';
import {
  UnreadError,
  type ServerUnreadSnapshot,
  type UnreadAdapter,
} from './unread';
import {
  deferred,
  otherServerId,
  serverId,
  session,
  snapshot,
} from './unreadLive.test-support';

beforeEach(() => {
  vi.useFakeTimers();
  setActiveSession(session);
});
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.useRealTimers();
});

describe('session unread owner (T3 / AC1–7)', () => {
  it('saturates bounded recovery reads and keeps a dirty follow-up scoped and serialized (DIS-274 T4 / AC2,4)', async () => {
    const ids = Array.from(
      { length: 12 },
      (_, i) => `10000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    );
    const pending = new Map<
      string,
      ReturnType<typeof deferred<ServerUnreadSnapshot>>
    >();
    const activeByScope = new Map<string, number>();
    let recovery = false;
    let active = 0;
    let peak = 0;
    let scopePeak = 0;
    const readServer = vi.fn<UnreadAdapter['readServer']>(async (id) => {
      if (!recovery) return snapshot(id);
      active += 1;
      peak = Math.max(peak, active);
      const scopeActive = (activeByScope.get(id) ?? 0) + 1;
      activeByScope.set(id, scopeActive);
      scopePeak = Math.max(scopePeak, scopeActive);
      const read = deferred<ServerUnreadSnapshot>();
      pending.set(id, read);
      try {
        return await read.promise;
      } finally {
        active -= 1;
        activeByScope.set(id, scopeActive - 1);
      }
    });
    const h = await start(ids, { readServer });
    await h.boot();
    expect(readServer).toHaveBeenCalledTimes(12);
    recovery = true;
    await settle(() => h.live.recover('1', 'queue_reset'));
    expect(active).toBe(8);
    await settle(() => {
      h.live.invalidate('2', ids[0]);
      h.live.invalidate('3', ids[0]);
    });
    expect(active).toBe(8);
    // Resolve in mixed order while new queued scopes and the dirty rerun drain.
    for (let round = 0; round < 20 && pending.size > 0; round += 1) {
      const entries = [...pending.entries()];
      const [id, read] = entries[round % 2 === 0 ? entries.length - 1 : 0];
      pending.delete(id);
      await settle(() => read.resolve(snapshot(id, true)));
    }
    expect(pending.size).toBe(0);
    expect(active).toBe(0);
    expect(peak).toBe(8);
    expect(scopePeak).toBe(1);
    expect(readServer.mock.calls.filter(([id]) => id === ids[0])).toHaveLength(
      3,
    );
    ids.slice(1).forEach((id) => {
      expect(
        readServer.mock.calls.filter(([readId]) => readId === id),
      ).toHaveLength(2);
    });
    await settle(() => h.live.heartbeat('2', '3'));
    expect(h.result.current.health).toBe('live');
    // After recovery, an ordinary burst reads only its dirty scope.
    recovery = false;
    await settle(() => {
      h.live.invalidate('4', ids[1]);
      h.live.invalidate('5', ids[1]);
    });
    expect(
      readServer.mock.calls.filter(([id]) => id === ids[1]).length,
    ).toBeLessThanOrEqual(4);
    ids.slice(2).forEach((id) => {
      expect(
        readServer.mock.calls.filter(([readId]) => readId === id),
      ).toHaveLength(2);
    });
    expect(h.live.attempts[0].connection.resync).not.toHaveBeenCalled();
    const completedReads = readServer.mock.calls.length;
    for (let checkpoint = 3; checkpoint <= 18; checkpoint += 1) {
      await act(async () => vi.advanceTimersByTimeAsync(2000));
      await settle(() => h.live.heartbeat(String(checkpoint), '5'));
    }
    expect(readServer).toHaveBeenCalledTimes(completedReads);
    expect(h.result.current.health).toBe('live');
  });

  it.each(['session replacement', 'logout', 'remove/readd', 'suspend/resume'])(
    'fences a late recovery result after %s (DIS-274 T4 / AC2,5)',
    async (boundary) => {
      const late = deferred<ServerUnreadSnapshot>();
      const readServer = vi
        .fn<UnreadAdapter['readServer']>()
        .mockResolvedValueOnce(snapshot())
        .mockReturnValueOnce(late.promise)
        .mockResolvedValue(snapshot());
      const h = await start([serverId], { readServer });
      await h.boot();
      await settle(() => h.live.recover('1', 'queue_reset'));
      const old = h.live.attempts[0];
      const signal = readServer.mock.calls[1][1];
      await settle(() => {
        if (boundary === 'session replacement') {
          setActiveSession({
            ...session,
            identity: {
              ...session.identity,
              sessionId: '13000000-0000-4000-8000-000000000002',
            },
          });
        } else if (boundary === 'logout') clearActiveSession();
        else if (boundary === 'remove/readd')
          h.result.current.removeScopes([serverId]);
        else h.result.current.suspend();
      });
      expect(signal.aborted).toBe(true);
      if (boundary !== 'remove/readd') expect(old.signal.aborted).toBe(true);
      await settle(() => {
        late.resolve(snapshot(serverId, true));
        h.live.invalidate('2', serverId, 0);
      });
      expect(h.result.current.snapshots[serverId]?.hasUnread).not.toBe(true);
      if (boundary === 'logout') {
        expect(h.result.current.snapshots).toEqual({});
        expect(readServer).toHaveBeenCalledTimes(2);
        return;
      }
      await settle(() => {
        if (boundary === 'suspend/resume') h.result.current.resume();
        else h.result.current.retainScopes([serverId]);
      });
      await h.boot();
      expect(h.result.current.snapshots[serverId]).toEqual(snapshot());
      // Re-admission keeps this subscription's received target; checkpoint 1/0
      // from boot cannot cover the old recovery and removed-scope control 2.
      await settle(() =>
        h.live.heartbeat('2', boundary === 'remove/readd' ? '2' : '0'),
      );
      expect(h.result.current.snapshots[serverId]).toEqual(snapshot());
      expect(h.result.current.scopeHealth[serverId]).toBe('live');
      const recoveredReads = readServer.mock.calls.length;
      await settle(() => h.result.current.focus());
      expect(readServer).toHaveBeenCalledTimes(recoveredReads);
    },
  );
  it('admits another scope after token promotion and reconnects the promoted feed (R2/R6 / AC3,5)', async () => {
    const h = await start();
    await h.boot();
    await settle(() =>
      setActiveSession({ ...session, accessToken: 'dis-271-renewed-token' }),
    );
    expect(h.live.attempts).toHaveLength(2);
    expect(h.live.attempts[0].connection.close).not.toHaveBeenCalled();
    expect(h.readServer).toHaveBeenCalledTimes(1);
    await settle(() => {
      h.live.ready(1);
      h.live.heartbeat();
    });
    expect(h.readServer).toHaveBeenCalledTimes(2);
    expect(h.live.attempts[0].connection.close).toHaveBeenCalled();
    expect(h.live.attempts[1].accessToken).toBe('dis-271-renewed-token');

    await settle(() => h.result.current.retainScopes([otherServerId]));
    expect(h.live.attempts[1].connection.setScopes).toHaveBeenLastCalledWith(
      expect.arrayContaining([serverId, otherServerId]),
      expect.any(String),
    );
    expect(h.result.current.snapshots[otherServerId]).toBeUndefined();
    await settle(() => h.live.ready(1));
    expect(h.result.current.snapshots[otherServerId]).toEqual(
      snapshot(otherServerId),
    );
    expect(
      h.readServer.mock.calls.filter(([id]) => id === otherServerId),
    ).toHaveLength(1);

    await settle(() => h.live.attempts[1].listener.onStatus('closed'));
    expect(h.result.current.health).not.toBe('live');
    await act(async () => vi.advanceTimersByTimeAsync(249));
    expect(h.live.attempts).toHaveLength(2);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(h.live.attempts).toHaveLength(3);
    expect(h.live.attempts[2].accessToken).toBe('dis-271-renewed-token');
    expect(h.live.attempts[2].connection.setScopes).toHaveBeenLastCalledWith(
      expect.arrayContaining([serverId, otherServerId]),
      expect.any(String),
    );
    const beforeReady = h.readServer.mock.calls.length;
    await settle(() => {
      h.live.ready(2);
      h.live.heartbeat();
    });
    expect(h.readServer).toHaveBeenCalledTimes(beforeReady + 2);
    expect(h.result.current.health).toBe('live');
  });

  it('does not drain a dirty queued read while suspended (R2/R7 / AC4,5)', async () => {
    const pending = deferred<ServerUnreadSnapshot>();
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(snapshot(serverId, true));
    const h = await start([serverId], { readServer });
    await h.boot();
    await settle(() => h.live.invalidate('1'));
    expect(readServer).toHaveBeenCalledTimes(1);
    await settle(() => {
      h.result.current.suspend();
      pending.reject(new Error('aborted by background suspension'));
    });
    expect(readServer.mock.calls[0][1].aborted).toBe(true);
    expect(h.live.attempts[0].signal.aborted).toBe(true);
    expect(readServer).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(60000));
    expect(readServer).toHaveBeenCalledTimes(1);
    expect(h.live.attempts).toHaveLength(1);

    await settle(() => h.result.current.resume());
    expect(h.live.attempts).toHaveLength(2);
    expect(readServer).toHaveBeenCalledTimes(1);
    await settle(() => {
      h.live.ready(1);
      h.live.heartbeat();
    });
    expect(readServer).toHaveBeenCalledTimes(2);
    expect(readServer.mock.calls[1][1].aborted).toBe(false);
    expect(h.result.current.snapshots[serverId]).toEqual(
      snapshot(serverId, true),
    );
  });

  it('waits for ready, then reads the authoritative baseline', async () => {
    const h = await start();
    expect(h.readServer).not.toHaveBeenCalled();
    await h.boot();
    expect(h.readServer).toHaveBeenCalledExactlyOnceWith(
      serverId,
      expect.any(AbortSignal),
    );
    expect(h.result.current.snapshots[serverId]).toEqual(snapshot());
    expect(h.result.current.health).toBe('live');
  });

  it('uses three bounded ordinary-read retries and then waits for a meaningful trigger', async () => {
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockRejectedValue(new UnreadError('network_error'));
    const h = await start([serverId], { readServer });
    await h.boot();
    let checkpoint = 1;
    for (const delay of [250, 1000, 4000]) {
      const count = readServer.mock.calls.length;
      const firstHalf = Math.floor(delay / 2);
      await act(async () => vi.advanceTimersByTimeAsync(firstHalf));
      await settle(() => h.live.heartbeat(String(++checkpoint)));
      await act(async () => vi.advanceTimersByTimeAsync(delay - firstHalf - 1));
      expect(readServer).toHaveBeenCalledTimes(count);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(readServer).toHaveBeenCalledTimes(count + 1);
      await settle(() => h.live.heartbeat(String(++checkpoint)));
    }
    expect(readServer).toHaveBeenCalledTimes(4);
    expect(h.result.current.health).not.toBe('live');
    for (let i = 0; i < 15; i += 1) {
      await act(async () => vi.advanceTimersByTimeAsync(2000));
      await settle(() => h.live.heartbeat(String(++checkpoint)));
    }
    expect(readServer).toHaveBeenCalledTimes(4);
  });

  it('recovers on focus only while degraded and rejects excess scope admission explicitly', async () => {
    const h = await start();
    await h.boot();
    await settle(() => h.result.current.focus());
    expect(h.readServer).toHaveBeenCalledTimes(1);
    const excess = Array.from(
      { length: 501 },
      (_, i) => `10000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    );
    await settle(() => h.result.current.retainScopes(excess));
    expect(h.result.current.error).toBeTruthy();
    expect(
      h.live.attempts.every((attempt) =>
        vi
          .mocked(attempt.connection.setScopes)
          .mock.calls.every(([ids]) => ids.length <= 500),
      ),
    ).toBe(true);
  });

  it('serializes a baseline race and coalesces a burst during GET into one follow-up', async () => {
    const pending = deferred<ServerUnreadSnapshot>();
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(snapshot(serverId, true));
    const h = await start([serverId], { readServer });
    await h.boot();
    await settle(() => {
      for (let i = 1; i <= 100; i += 1) h.live.invalidate(String(i));
    });
    expect(readServer).toHaveBeenCalledTimes(1);
    await settle(() => pending.resolve(snapshot()));
    expect(readServer).toHaveBeenCalledTimes(2);
    expect(h.result.current.snapshots[serverId]).toEqual(
      snapshot(serverId, true),
    );
  });

  it('limits global reads to eight and never overlaps a scope', async () => {
    const ids = Array.from(
      { length: 20 },
      (_, i) => `10000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    );
    const reads = new Map<
      string,
      ReturnType<typeof deferred<ServerUnreadSnapshot>>
    >();
    const readServer = vi.fn<UnreadAdapter['readServer']>((id) => {
      expect(reads.has(id)).toBe(false);
      const pending = deferred<ServerUnreadSnapshot>();
      reads.set(id, pending);
      return pending.promise;
    });
    const h = await start(ids, { readServer });
    await h.boot();
    expect(readServer).toHaveBeenCalledTimes(8);
    const first = ids[0];
    await settle(() => h.live.invalidate('1', first));
    expect(readServer).toHaveBeenCalledTimes(8);
    const completed = reads.get(first)!;
    reads.delete(first);
    await settle(() => completed.resolve(snapshot(first)));
    expect(readServer).toHaveBeenCalledTimes(9);
    expect(reads.size).toBe(8);
  });

  it('retains loaded-page scopes across route unmounts and removes only explicit scopes', async () => {
    const h = await start();
    await h.boot();
    await settle(() => h.result.current.retainScopes([otherServerId]));
    expect(h.live.attempts[0].connection.setScopes).toHaveBeenLastCalledWith(
      expect.arrayContaining([serverId, otherServerId]),
      expect.any(String),
    );
    await settle(() => h.live.ready());
    await settle(() => h.result.current.retainScopes([otherServerId]));
    expect(h.live.attempts[0].connection.close).not.toHaveBeenCalled();
    await settle(() => h.live.invalidate('1', serverId));
    expect(h.result.current.snapshots[serverId]).toBeDefined();
    await settle(() => h.result.current.removeScopes([serverId]));
    expect(h.result.current.snapshots[serverId]).toBeUndefined();
    expect(h.live.attempts[0].connection.setScopes).toHaveBeenLastCalledWith(
      [otherServerId],
      expect.any(String),
    );
  });

  it('rejects obsolete scope responses after remove/readd without overlapping GETs', async () => {
    const old = deferred<ServerUnreadSnapshot>();
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockReturnValueOnce(old.promise)
      .mockResolvedValue(snapshot());
    const h = await start([serverId], { readServer });
    await h.boot();
    const signal = readServer.mock.calls[0][1];
    await settle(() => h.result.current.removeScopes([serverId]));
    expect(signal.aborted).toBe(true);
    await settle(() => h.result.current.retainScopes([serverId]));
    await settle(() => h.live.ready());
    await settle(() => old.resolve(snapshot(serverId, true)));
    expect(h.result.current.snapshots[serverId]).toEqual(snapshot());
  });

  it('rejects late old-session reads and events, including same-user replacement', async () => {
    const old = deferred<ServerUnreadSnapshot>();
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockReturnValueOnce(old.promise)
      .mockResolvedValue(snapshot());
    const h = await start([serverId], { readServer });
    await h.boot();
    await settle(() =>
      setActiveSession({
        ...session,
        identity: {
          ...session.identity,
          sessionId: '13000000-0000-4000-8000-000000000002',
        },
      }),
    );
    expect(readServer.mock.calls[0][1].aborted).toBe(true);
    expect(h.live.attempts[0].signal.aborted).toBe(true);
    expect(h.result.current.snapshots).toEqual({});
    await settle(() => {
      old.resolve(snapshot(serverId, true));
      h.live.invalidate('1', serverId, 0);
    });
    expect(h.result.current.snapshots).toEqual({});
    await settle(() => h.result.current.retainScopes([serverId]));
    await h.boot();
    expect(h.result.current.snapshots[serverId]).toEqual(snapshot());
  });

  it('closes all resources on logout and ignores late write completion', async () => {
    const write = deferred<void>();
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockResolvedValue(snapshot(serverId, true));
    const markAll = vi
      .fn<NonNullable<UnreadAdapter['markAll']>>()
      .mockReturnValue(write.promise);
    const h = await start([serverId], { readServer, markAll });
    await h.boot();
    let command!: Promise<void>;
    await settle(() => {
      command = h.result.current.markAll();
    });
    await settle(clearActiveSession);
    expect(markAll.mock.calls[0][0].aborted).toBe(true);
    expect(h.live.attempts.every((attempt) => attempt.signal.aborted)).toBe(
      true,
    );
    await settle(() => {
      write.resolve();
      h.live.invalidate('1', serverId, 0);
    });
    await command;
    expect(readServer).toHaveBeenCalledTimes(1);
    expect(h.result.current.snapshots).toEqual({});
    const count = h.live.attempts.length;
    await act(async () => vi.advanceTimersByTimeAsync(60000));
    expect(h.live.adapter.connect).toHaveBeenCalledTimes(count);
  });

  it('keeps one surviving connection in StrictMode and cancels every attempt on unmount', async () => {
    const h = await start([serverId], undefined, true);
    await h.boot();
    expect(
      h.live.attempts.filter((attempt) => !attempt.signal.aborted),
    ).toHaveLength(1);
    h.unmount();
    expect(h.live.attempts.every((attempt) => attempt.signal.aborted)).toBe(
      true,
    );
    expect(
      h.live.attempts.every(
        (attempt) => vi.mocked(attempt.connection.close).mock.calls.length > 0,
      ),
    ).toBe(true);
  });

  it('keeps mark-all errors, reconciles partial commits, and preserves later arrivals', async () => {
    const pending = deferred<ServerUnreadSnapshot>();
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockResolvedValueOnce(snapshot(serverId, true))
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(snapshot(serverId, true));
    const markAll = vi.fn(async () => {
      throw new UnreadError('service_unavailable');
    });
    const h = await start([serverId], { readServer, markAll });
    await h.boot();
    await act(async () => h.result.current.markAll());
    expect(h.result.current.snapshots[serverId].hasUnread).toBe(true);
    expect(h.result.current.markAllError).toContain('no está disponible');
    await settle(() => h.live.invalidate('1'));
    await settle(() => pending.resolve(snapshot()));
    expect(readServer).toHaveBeenCalledTimes(3);
    expect(h.result.current.snapshots[serverId].hasUnread).toBe(true);
    expect(h.result.current.markAllError).toBeTruthy();
  });

  it('reconciles represented scopes after a successful mark-all without clearing optimistically', async () => {
    const pending = deferred<ServerUnreadSnapshot>();
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockResolvedValueOnce(snapshot(serverId, true))
      .mockReturnValueOnce(pending.promise);
    const h = await start([serverId], {
      readServer,
      markAll: vi.fn().mockResolvedValue(undefined),
    });
    await h.boot();
    await act(async () => h.result.current.markAll());
    expect(h.result.current.snapshots[serverId].hasUnread).toBe(true);
    await settle(() => pending.resolve(snapshot()));
    expect(h.result.current.snapshots[serverId].hasUnread).toBe(false);
  });

  it('reconciles every represented server after only the first mark-all batch commits', async () => {
    let partial = false;
    const readServer = vi.fn<UnreadAdapter['readServer']>(async (id) =>
      snapshot(id, !partial || id === otherServerId),
    );
    const markAll = vi.fn(async () => {
      partial = true;
      throw new UnreadError('service_unavailable');
    });
    const h = await start([serverId, otherServerId], { readServer, markAll });
    await h.boot();
    expect(h.result.current.snapshots[serverId].hasUnread).toBe(true);
    expect(h.result.current.snapshots[otherServerId].hasUnread).toBe(true);
    await act(async () => h.result.current.markAll());
    await settle();
    expect(readServer).toHaveBeenCalledTimes(4);
    expect(h.result.current.snapshots[serverId].hasUnread).toBe(false);
    expect(h.result.current.snapshots[otherServerId].hasUnread).toBe(true);
    expect(h.result.current.markAllError).toBeTruthy();
  });

  it('uses focus to recover failed scopes without repeating healthy reads', async () => {
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockResolvedValueOnce(snapshot(serverId, true))
      .mockRejectedValueOnce(new UnreadError('network_error'))
      .mockResolvedValue(snapshot());
    const h = await start([serverId], { readServer });
    await h.boot();
    await settle(() => h.live.recover('1'));
    expect(h.result.current.health).not.toBe('live');
    await settle(() => h.result.current.focus());
    expect(readServer).toHaveBeenCalledTimes(3);
    expect(h.result.current.snapshots[serverId].hasUnread).toBe(false);
    expect(h.result.current.health).not.toBe('live');
    await settle(() => h.live.heartbeat('2', '1'));
    expect(h.result.current.health).toBe('live');
    await settle(() => h.result.current.focus());
    expect(readServer).toHaveBeenCalledTimes(3);
  });

  it('does not let duplicate or reordered controls repeat GETs or move badges backward', async () => {
    const h = await start();
    await h.boot();
    await settle(() => h.live.invalidate('1'));
    await settle(() => h.live.invalidate('2'));
    await settle(() => {
      h.live.invalidate('2');
      h.live.invalidate('1');
    });
    expect(h.readServer).toHaveBeenCalledTimes(3);
    expect(h.result.current.snapshots[serverId]).toEqual(snapshot());
  });

  it('allows one visibly degraded fallback baseline if readiness fails, without reconnect GET loops', async () => {
    const h = await start();
    await settle(() =>
      h.live.attempts[0].listener.onError(new Error('feed unavailable')),
    );
    expect(h.readServer).toHaveBeenCalledTimes(1);
    expect(h.result.current.health).not.toBe('live');
    for (const delay of [250, 1000, 4000, 30000, 30000]) {
      await act(async () => vi.advanceTimersByTimeAsync(delay));
      await settle(() =>
        h.live.attempts.at(-1)!.listener.onError(new Error('feed unavailable')),
      );
    }
    expect(h.readServer).toHaveBeenCalledTimes(1);
    await settle(() => h.result.current.retainScopes([otherServerId]));
    await settle(() =>
      h.live.attempts.at(-1)!.listener.onError(new Error('feed unavailable')),
    );
    expect(
      h.readServer.mock.calls.filter(([id]) => id === otherServerId),
    ).toHaveLength(1);
  });

  it('bounds reconnect attempts at 250ms, 1s, 4s, then at least 30s', async () => {
    const h = await start();
    for (const delay of [250, 1000, 4000, 30000, 30000]) {
      await settle(() => h.live.attempts.at(-1)!.listener.onStatus('closed'));
      const count = h.live.attempts.length;
      await act(async () => vi.advanceTimersByTimeAsync(delay - 1));
      expect(h.live.attempts).toHaveLength(count);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(h.live.attempts).toHaveLength(count + 1);
    }
    await settle(clearActiveSession);
    const count = h.live.attempts.length;
    await act(async () => vi.advanceTimersByTimeAsync(60000));
    expect(h.live.attempts).toHaveLength(count);
  });

  it('replaces a renewed-token socket only after its readiness and fresh baseline', async () => {
    const replacement = deferred<ServerUnreadSnapshot>();
    const readServer = vi
      .fn<UnreadAdapter['readServer']>()
      .mockResolvedValueOnce(snapshot(serverId, true))
      .mockReturnValueOnce(replacement.promise);
    const h = await start([serverId], { readServer });
    await h.boot();
    await settle(() =>
      setActiveSession({ ...session, accessToken: 'dis-271-renewed-token' }),
    );
    expect(h.live.attempts).toHaveLength(2);
    expect(h.live.attempts[0].connection.close).not.toHaveBeenCalled();
    expect(readServer).toHaveBeenCalledTimes(1);
    await settle(() => {
      h.live.ready(1);
      h.live.heartbeat('1');
    });
    expect(readServer).toHaveBeenCalledTimes(2);
    expect(h.live.attempts[0].connection.close).not.toHaveBeenCalled();
    await settle(() => replacement.resolve(snapshot()));
    expect(h.live.attempts[0].connection.close).toHaveBeenCalled();
    await settle(() => h.live.invalidate('999', serverId, 0));
    expect(h.result.current.snapshots[serverId].hasUnread).toBe(false);
    expect(readServer).toHaveBeenCalledTimes(2);
  });

  it('suspends in background, then resubscribes current scopes with the current session', async () => {
    const h = await start();
    await h.boot();
    await settle(() => h.result.current.suspend());
    expect(h.live.attempts[0].signal.aborted).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(120000));
    expect(h.live.attempts).toHaveLength(1);
    expect(h.readServer).toHaveBeenCalledTimes(1);
    await settle(() =>
      setActiveSession({ ...session, accessToken: 'foreground-token' }),
    );
    expect(h.live.attempts).toHaveLength(1);
    await settle(() => h.result.current.resume());
    expect(h.live.attempts).toHaveLength(2);
    await h.boot();
    expect(h.readServer).toHaveBeenCalledTimes(2);
  });
});
