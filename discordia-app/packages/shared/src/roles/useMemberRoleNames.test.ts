import { refreshProfileSummaries } from '../profile/profileRefresh';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import type { ProfileNamesReader } from '../profile/gatewayProfileNames';
import type { ServerMemberRef } from './memberRoles';
import {
  memberAdapter,
  memberPage,
  renewedSession,
} from './memberRoleTestFixtures';
import { deferred, otherServerId, serverId, session } from './testFixtures';
import { useMemberRoleNames } from './useMemberRoleNames';

const members = memberPage.members;
function refs(count: number): ServerMemberRef[] {
  return Array.from({ length: count }, (_, index) => ({
    membershipId: `00000000-0000-4000-8000-${String(index + 1000).padStart(12, '0')}`,
    userId: `00000000-0000-4000-8000-${String(index + 2000).padStart(12, '0')}`,
  }));
}
function scope() {
  return {
    serverId,
    members,
    reader: vi.fn<ProfileNamesReader>(
      async (ids) => new Map(ids.map((id) => [id, 'Alex'])),
    ),
    adapter: memberAdapter(),
  };
}
function show(props = scope()) {
  return {
    props,
    ...renderHook(
      (current) =>
        useMemberRoleNames(
          current.serverId,
          current.members,
          current.reader,
          current.adapter,
        ),
      { initialProps: props },
    ),
  };
}
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

describe('DIS-184 member display-name resolution contract', () => {
  it('does not request profiles when no member is displayed', () => {
    const props = { ...scope(), members: [] };
    const { result } = show(props);
    expect(props.reader).not.toHaveBeenCalled();
    expect(result.current.names.size).toBe(0);
    expect(result.current.loading).toBe(false);
  });

  it('resolves newly displayed users in sequential batches of at most 50', async () => {
    const first = deferred<ReadonlyMap<string, string>>();
    const props = { ...scope(), members: refs(105) };
    props.reader.mockReturnValueOnce(first.promise);
    const { result } = show(props);
    expect(props.reader).toHaveBeenCalledTimes(1);
    expect(props.reader.mock.calls[0][0]).toEqual(
      props.members.slice(0, 50).map((m) => m.userId),
    );
    expect(props.reader.mock.calls[0][1]).toBeInstanceOf(AbortSignal);
    expect(result.current.loading).toBe(true);
    await act(async () =>
      first.resolve(
        new Map(props.members.slice(0, 50).map((m) => [m.userId, 'Alex'])),
      ),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(props.reader.mock.calls.map(([ids]) => ids.length)).toEqual([
      50, 50, 5,
    ]);
    expect(props.reader.mock.calls.flatMap(([ids]) => [...ids])).toEqual(
      props.members.map((m) => m.userId),
    );
    expect(result.current.names.size).toBe(105);
    expect(
      [...result.current.names.values()].every(
        (name) => name.status === 'resolved',
      ),
    ).toBe(true);
  });

  it('keeps duplicate display names distinct by membership identity', async () => {
    const props = { ...scope(), members: refs(2) };
    const { result } = show(props);
    await waitFor(() => expect(result.current.loading).toBe(false));
    for (const member of props.members) {
      expect(result.current.names.get(member.membershipId)).toEqual({
        status: 'resolved',
        displayName: 'Alex',
      });
    }
    expect(result.current.names.size).toBe(2);
  });

  it('does not refetch on equivalent roster renders and resolves only a newly loaded page', async () => {
    const all = refs(3);
    const props = { ...scope(), members: all.slice(0, 2) };
    const { result, rerender } = show(props);
    await waitFor(() => expect(result.current.loading).toBe(false));
    rerender({ ...props, members: props.members.map((m) => ({ ...m })) });
    expect(props.reader).toHaveBeenCalledTimes(1);
    rerender({ ...props, members: all });
    await waitFor(() =>
      expect(result.current.names.get(all[2].membershipId)?.status).toBe(
        'resolved',
      ),
    );
    expect(props.reader).toHaveBeenNthCalledWith(
      2,
      [all[2].userId],
      expect.any(AbortSignal),
    );
    expect(result.current.names.get(all[0].membershipId)?.status).toBe(
      'resolved',
    );
  });

  it('marks omitted profiles missing without fallback or an automatic retry', async () => {
    const props = { ...scope(), members: refs(2) };
    props.reader.mockResolvedValueOnce(
      new Map([[props.members[0].userId, 'Alex']]),
    );
    const { result, rerender } = show(props);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.names.get(props.members[1].membershipId)).toEqual({
      status: 'missing',
    });
    rerender({ ...props, members: [...props.members] });
    expect(props.reader).toHaveBeenCalledTimes(1);
    await act(async () => result.current.retry(props.members[1].membershipId));
    expect(props.reader).toHaveBeenNthCalledWith(
      2,
      [props.members[1].userId],
      expect.any(AbortSignal),
    );
    expect(result.current.names.get(props.members[1].membershipId)).toEqual({
      status: 'resolved',
      displayName: 'Alex',
    });
  });

  it('keeps a raw reader failure out of state and retries only on explicit action', async () => {
    const props = scope();
    props.reader.mockRejectedValueOnce(new Error('private-provider-detail'));
    const { result, rerender } = show(props);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.names.get(members[0].membershipId)).toEqual({
      status: 'failed',
    });
    expect(JSON.stringify([...result.current.names])).not.toContain(
      'private-provider-detail',
    );
    rerender({ ...props });
    expect(props.reader).toHaveBeenCalledTimes(1);
    await act(async () => result.current.retry(members[0].membershipId));
    expect(result.current.names.get(members[0].membershipId)?.status).toBe(
      'resolved',
    );
    expect(props.reader).toHaveBeenCalledTimes(2);
  });

  it('retains successful earlier batches when a later batch fails', async () => {
    const props = { ...scope(), members: refs(51) };
    props.reader.mockImplementationOnce(
      async (ids) => new Map(ids.map((id) => [id, 'Alex'])),
    );
    props.reader.mockRejectedValueOnce(new Error('private-provider-detail'));
    const { result } = show(props);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(
      result.current.names.get(props.members[0].membershipId)?.status,
    ).toBe('resolved');
    expect(
      result.current.names.get(props.members[50].membershipId)?.status,
    ).toBe('failed');
    expect(props.reader).toHaveBeenCalledTimes(2);
  });

  it('serializes duplicate retry presses and ignores unknown or retired memberships', async () => {
    const props = scope();
    const pending = deferred<ReadonlyMap<string, string>>();
    props.reader
      .mockResolvedValueOnce(new Map())
      .mockReturnValueOnce(pending.promise);
    const { result } = show(props);
    await waitFor(() => expect(result.current.loading).toBe(false));
    let retry!: Promise<void>;
    act(() => {
      retry = result.current.retry(members[0].membershipId);
      void result.current.retry(members[0].membershipId);
      void result.current.retry('retired-membership');
    });
    expect(props.reader).toHaveBeenCalledTimes(2);
    await act(async () => {
      pending.resolve(new Map([[members[0].userId, 'Alex']]));
      await retry;
    });
    expect(result.current.names.get(members[0].membershipId)?.status).toBe(
      'resolved',
    );
  });

  it('aborts departed-member reads and rejects a late name after a leave/rejoin incarnation change', async () => {
    const props = scope();
    const old = deferred<ReadonlyMap<string, string>>();
    props.reader.mockReturnValueOnce(old.promise);
    const { result, rerender } = show(props);
    const replacement = {
      ...members[0],
      membershipId: refs(1)[0].membershipId,
    };
    rerender({ ...props, members: [replacement] });
    expect(props.reader.mock.calls[0][1].aborted).toBe(true);
    await waitFor(() =>
      expect(result.current.names.get(replacement.membershipId)?.status).toBe(
        'resolved',
      ),
    );
    await act(async () =>
      old.resolve(new Map([[members[0].userId, 'Retired name']])),
    );
    expect(result.current.names.has(members[0].membershipId)).toBe(false);
    expect(result.current.names.get(replacement.membershipId)).toEqual({
      status: 'resolved',
      displayName: 'Alex',
    });
    expect(props.reader).toHaveBeenCalledTimes(2);
  });

  it.each([
    'server',
    'adapter',
    'reader',
    'login',
    'roster',
    'unmount',
  ] as const)(
    'retires a retry queued behind an automatic batch after %s replacement',
    async (change) => {
      const props = { ...scope(), members: refs(51) };
      const pending = deferred<ReadonlyMap<string, string>>();
      props.reader
        .mockResolvedValue(new Map())
        .mockResolvedValueOnce(new Map())
        .mockReturnValueOnce(pending.promise);
      const { result, rerender, unmount } = show(props);
      await waitFor(() => expect(props.reader).toHaveBeenCalledTimes(2));
      expect(
        result.current.names.get(props.members[0].membershipId)?.status,
      ).toBe('missing');
      let queued!: Promise<void>;
      act(() => {
        queued = result.current.retry(props.members[0].membershipId);
      });
      expect(props.reader).toHaveBeenCalledTimes(2);

      const replacementReader = vi.fn<ProfileNamesReader>(
        async () => new Map(),
      );
      const next = {
        ...props,
        serverId: change === 'server' ? otherServerId : serverId,
        adapter: change === 'adapter' ? memberAdapter() : props.adapter,
        reader: change === 'reader' ? replacementReader : props.reader,
        members: change === 'roster' ? refs(52) : props.members,
      };
      await act(async () => {
        if (change === 'login')
          setActiveSession({
            ...session,
            identity: { ...session.identity, sessionId: 'replacement-login' },
          });
        if (change === 'unmount') unmount();
        else rerender(next);
      });
      expect(props.reader.mock.calls[1][1].aborted).toBe(true);
      if (change !== 'unmount')
        await waitFor(() => expect(result.current.loading).toBe(false));
      const callsBeforeSettlement =
        props.reader.mock.calls.length + replacementReader.mock.calls.length;
      await act(async () => {
        pending.resolve(new Map());
        await queued;
      });
      expect(
        props.reader.mock.calls.length + replacementReader.mock.calls.length,
      ).toBe(callsBeforeSettlement);
      if (change !== 'unmount')
        expect(
          result.current.names.get(props.members[0].membershipId)?.status,
        ).toBe('missing');
    },
  );

  it.each(['server', 'adapter', 'reader', 'login'] as const)(
    'retires requests and names after %s replacement, ignoring late successes and failures',
    async (change) => {
      const props = scope();
      const old = deferred<ReadonlyMap<string, string>>();
      props.reader.mockReturnValueOnce(old.promise);
      const { result, rerender } = show(props);
      const next = {
        ...props,
        serverId: change === 'server' ? otherServerId : serverId,
        adapter: change === 'adapter' ? memberAdapter() : props.adapter,
        reader: change === 'reader' ? scope().reader : props.reader,
      };
      await act(async () => {
        if (change === 'login')
          setActiveSession({
            ...session,
            identity: { ...session.identity, sessionId: 'replacement-login' },
          });
        rerender(next);
      });
      expect(props.reader.mock.calls[0][1].aborted).toBe(true);
      await waitFor(() =>
        expect(result.current.names.get(members[0].membershipId)?.status).toBe(
          'resolved',
        ),
      );
      await act(async () =>
        old.resolve(new Map([[members[0].userId, 'Retired name']])),
      );
      expect(result.current.names.get(members[0].membershipId)).toEqual({
        status: 'resolved',
        displayName: 'Alex',
      });
      // Repeat with a rejected retired request; a failure must not poison a fresh scope.
      const lateFailure = deferred<ReadonlyMap<string, string>>();
      next.reader.mockReturnValueOnce(lateFailure.promise);
      rerender({ ...next, serverId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
      rerender({ ...next, serverId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' });
      await waitFor(() => expect(result.current.loading).toBe(false));
      await act(async () =>
        lateFailure.reject(new Error('private-retired-failure')),
      );
      expect(result.current.names.get(members[0].membershipId)?.status).toBe(
        'resolved',
      );
    },
  );

  it('preserves names and pending reads during token renewal in the same logical session', async () => {
    const props = scope();
    const pending = deferred<ReadonlyMap<string, string>>();
    props.reader.mockReturnValueOnce(pending.promise);
    const { result } = show(props);
    await act(async () => setActiveSession(renewedSession));
    expect(props.reader.mock.calls[0][1].aborted).toBe(false);
    await act(async () =>
      pending.resolve(new Map([[members[0].userId, 'Alex']])),
    );
    expect(result.current.names.get(members[0].membershipId)?.status).toBe(
      'resolved',
    );
    expect(props.reader).toHaveBeenCalledTimes(1);
  });

  it('clears names on logout and ignores a late response without requesting logged-out profiles', async () => {
    const props = scope();
    const old = deferred<ReadonlyMap<string, string>>();
    props.reader.mockReturnValueOnce(old.promise);
    const { result } = show(props);
    await act(async () => clearActiveSession());
    expect(props.reader.mock.calls[0][1].aborted).toBe(true);
    await act(async () =>
      old.resolve(new Map([[members[0].userId, 'Retired name']])),
    );
    expect(result.current.names.size).toBe(0);
    expect(props.reader).toHaveBeenCalledTimes(1);
  });

  it('aborts on unmount and rejects retained retry callbacks from a retired scope', async () => {
    const props = scope();
    const old = deferred<ReadonlyMap<string, string>>();
    props.reader.mockReturnValueOnce(old.promise);
    const { result, unmount } = show(props);
    const retry = result.current.retry;
    unmount();
    expect(props.reader.mock.calls[0][1].aborted).toBe(true);
    await act(async () => {
      old.resolve(new Map([[members[0].userId, 'Retired name']]));
      await retry(members[0].membershipId);
    });
    expect(props.reader).toHaveBeenCalledTimes(1);
  });
});

it('retains status with identity and removes it after the next successful refresh', async () => {
  const props = scope();
  const summaries = vi.fn(
    async () =>
      new Map(
        members.map((member) => [
          member.userId,
          { displayName: 'Alex', avatarUrl: null, customStatus: 'Busy' },
        ]),
      ),
  );
  Object.assign(props.reader, { readSummaries: summaries });
  const { result } = show(props);
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.names.get(members[0].membershipId)).toMatchObject({
    displayName: 'Alex',
    customStatus: 'Busy',
  });
  summaries.mockResolvedValue(
    new Map(
      members.map((member) => [
        member.userId,
        { displayName: 'Alex', avatarUrl: null, customStatus: '' },
      ]),
    ),
  );
  act(() => refreshProfileSummaries(true));
  await waitFor(() => expect(summaries).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(result.current.names.get(members[0].membershipId)).toMatchObject({
      displayName: 'Alex',
      customStatus: '',
    }),
  );
  expect(props.reader).not.toHaveBeenCalled();
});
