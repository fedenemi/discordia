import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  deferred,
  session,
  serverId,
} from '../notifications/unreadLive.test-support';
import { useServerDeparture } from './useServerDeparture';
import { MembershipOwnerError, type ServerMembership } from './membership';
import { ServerError } from './servers';

const member: ServerMembership = {
  serverId,
  membershipId: 'membership-one',
  isOwner: false,
};
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});
function harness() {
  const adapter = {
    current: vi.fn(
      async (
        _id: string,
        _signal: AbortSignal,
      ): Promise<ServerMembership | null> => member,
    ),
    leave: vi.fn(
      async (_id: string, _member: string, _signal: AbortSignal) => {},
    ),
  };
  const departed = vi.fn();
  const hook = renderHook(
    ({ id }) => useServerDeparture(id, adapter, departed),
    { initialProps: { id: serverId } },
  );
  return { ...hook, adapter, departed };
}
async function run(action: () => Promise<void>) {
  await act(async () => {
    await action();
  });
}

it('requires explicit confirmation after a current read and cancels without writing', async () => {
  const h = harness();
  await run(h.result.current.open);
  expect(h.result.current.membership).toEqual(member);
  act(() => h.result.current.cancel());
  expect(h.result.current.visible).toBe(false);
  expect(h.adapter.leave).not.toHaveBeenCalled();
  expect(h.departed).not.toHaveBeenCalled();
});
it('serializes duplicate clicks, captures the ID, and requires authoritative absence before completion', async () => {
  const h = harness();
  await run(h.result.current.open);
  const pending = deferred<void>();
  h.adapter.leave.mockReturnValue(pending.promise);
  let first!: Promise<void>;
  act(() => {
    first = h.result.current.confirm();
    void h.result.current.confirm();
  });
  expect(h.adapter.leave).toHaveBeenCalledTimes(1);
  expect(h.adapter.leave.mock.calls[0].slice(0, 2)).toEqual([
    serverId,
    member.membershipId,
  ]);
  expect(h.departed).not.toHaveBeenCalled();
  h.adapter.current.mockResolvedValue(null);
  await act(async () => {
    pending.resolve();
    await first;
  });
  expect(h.departed).toHaveBeenCalledTimes(1);
});
it('explains the owner restriction without sending DELETE', async () => {
  const h = harness();
  h.adapter.current.mockResolvedValue({ ...member, isOwner: true });
  await run(h.result.current.open);
  await run(h.result.current.confirm);
  expect(h.result.current.error).toContain('transferencia de propiedad');
  expect(h.adapter.leave).not.toHaveBeenCalled();
});
it('handles ownership changing after the confirmation read', async () => {
  const h = harness();
  await run(h.result.current.open);
  h.adapter.leave.mockRejectedValue(new MembershipOwnerError());
  await run(h.result.current.confirm);
  expect(h.result.current.membership?.isOwner).toBe(true);
  expect(h.departed).not.toHaveBeenCalled();
});
it('does not retry an uncertain mutation; a same-ID read permits only a new explicit confirmation', async () => {
  const h = harness();
  await run(h.result.current.open);
  h.adapter.leave.mockRejectedValueOnce(
    new ServerError('Respuesta perdida', true),
  );
  await run(h.result.current.confirm);
  await run(h.result.current.confirm);
  expect(h.result.current.uncertain).toBe(true);
  expect(h.adapter.leave).toHaveBeenCalledTimes(1);
  await run(h.result.current.check);
  expect(h.result.current.uncertain).toBe(false);
  expect(h.adapter.leave).toHaveBeenCalledTimes(1);
});
it.each(['acknowledged', 'uncertain'])(
  'preserves a rejoin after an %s departure and requires a fresh confirmation',
  async (outcome) => {
    const h = harness();
    await run(h.result.current.open);
    const replacement = { ...member, membershipId: 'membership-two' };
    if (outcome === 'uncertain')
      h.adapter.leave.mockRejectedValueOnce(
        new ServerError('Respuesta perdida', true),
      );
    h.adapter.current.mockResolvedValue(replacement);
    await run(h.result.current.confirm);
    if (outcome === 'uncertain') await run(h.result.current.check);
    expect(h.result.current.membership).toEqual(replacement);
    expect(h.result.current.error).toContain('Confirmá de nuevo');
    expect(h.adapter.leave).toHaveBeenCalledTimes(1);
    expect(h.departed).not.toHaveBeenCalled();
    h.adapter.current.mockResolvedValue(null);
    await run(h.result.current.confirm);
    expect(h.adapter.leave.mock.calls[1][1]).toBe('membership-two');
    expect(h.departed).toHaveBeenCalledTimes(1);
  },
);
it('keeps navigation after an acknowledged write whose read fails; recovery performs no extra DELETE', async () => {
  const h = harness();
  await run(h.result.current.open);
  h.adapter.current.mockRejectedValueOnce(new ServerError('Sin conexión'));
  await run(h.result.current.confirm);
  expect(h.result.current.uncertain).toBe(true);
  expect(h.departed).not.toHaveBeenCalled();
  h.adapter.current.mockResolvedValue(null);
  await run(h.result.current.check);
  expect(h.adapter.leave).toHaveBeenCalledTimes(1);
  expect(h.departed).toHaveBeenCalledTimes(1);
});
it('accepts a token renewal in the same login scope', async () => {
  const h = harness();
  const pending = deferred<ServerMembership | null>();
  h.adapter.current.mockReturnValue(pending.promise);
  let work!: Promise<void>;
  act(() => {
    work = h.result.current.open();
  });
  act(() => setActiveSession({ ...session, accessToken: 'renewed' }));
  await act(async () => {
    pending.resolve(member);
    await work;
  });
  expect(h.result.current.membership).toEqual(member);
});
it.each(['logout', 'new-session', 'server', 'unmount'])(
  'retires a pending DELETE on %s, including adapters ignoring abort',
  async (retirement) => {
    const h = harness();
    await run(h.result.current.open);
    const pending = deferred<void>();
    h.adapter.leave.mockReturnValue(pending.promise);
    let work!: Promise<void>;
    act(() => {
      work = h.result.current.confirm();
    });
    const signal = h.adapter.leave.mock.calls[0][2];
    if (retirement === 'logout') act(() => clearActiveSession());
    if (retirement === 'new-session')
      act(() =>
        setActiveSession({
          ...session,
          identity: { ...session.identity, sessionId: 'different-login' },
        }),
      );
    if (retirement === 'server') h.rerender({ id: 'another-server' });
    if (retirement === 'unmount') h.unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => {
      pending.resolve();
      await work;
    });
    expect(h.departed).not.toHaveBeenCalled();
    expect(h.adapter.current).toHaveBeenCalledTimes(1);
  },
);
