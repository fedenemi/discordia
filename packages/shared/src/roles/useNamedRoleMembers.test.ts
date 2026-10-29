import { refreshProfileSummaries } from '../profile/profileRefresh';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { RoleError, type RoleMemberPage } from './roles';
import { createGatewayProfileNamesReader } from '../profile/gatewayProfileNames';
import { useNamedRoleMembers } from './useNamedRoleMembers';
import {
  memberService,
  namesReader,
  thirdMember,
} from './namedRoleMembers.testFixtures';
import {
  deferred,
  member,
  secondMember,
  serverId,
  otherServerId,
  roleId,
  secondRoleId,
  session,
} from './testFixtures';

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

function mount(api = memberService(), reader = namesReader()) {
  return {
    api,
    reader,
    ...renderHook(() => useNamedRoleMembers(serverId, roleId, api, reader)),
  };
}

function readerReplacement(refresh: boolean) {
  const pending = deferred<RoleMemberPage>();
  const api = memberService();
  api.listMembers.mockResolvedValue({ members: [member], nextCursor: null });
  if (!refresh) api.listMembers.mockReturnValueOnce(pending.promise);
  const original = namesReader();
  const replacement = namesReader().mockResolvedValue(
    new Map([[thirdMember.userId, 'Replacement reader']]),
  );
  const hook = renderHook(
    ({ reader }) => useNamedRoleMembers(serverId, roleId, api, reader),
    { initialProps: { reader: original } },
  );
  return { ...hook, api, pending, original, replacement };
}

type Retirement =
  'role' | 'server' | 'login' | 'reader' | 'refresh' | 'unmount';

function retryRetirement() {
  const api = memberService();
  api.listMembers.mockResolvedValue({ members: [member], nextCursor: null });
  const original = namesReader().mockResolvedValue(new Map());
  const replacement = namesReader().mockResolvedValue(new Map());
  const props = { server: serverId, selected: roleId, reader: original };
  const hook = renderHook(
    ({ server, selected, reader }) =>
      useNamedRoleMembers(server, selected, api, reader),
    { initialProps: props },
  );
  return { ...hook, api, original, replacement, props };
}

async function retireRetryScope(
  context: ReturnType<typeof retryRetirement>,
  change: Retirement,
) {
  const { api, props, rerender, result, replacement, unmount } = context;
  if (change === 'unmount') return unmount();
  if (change === 'refresh') {
    await act(async () => result.current.refresh());
    return;
  }
  api.listMembers.mockResolvedValue({
    members: [thirdMember],
    nextCursor: null,
  });
  if (change === 'role') rerender({ ...props, selected: secondRoleId });
  if (change === 'server') rerender({ ...props, server: otherServerId });
  if (change === 'reader') rerender({ ...props, reader: replacement });
  if (change === 'login') {
    act(() =>
      setActiveSession({
        ...session,
        identity: { ...session.identity, sessionId: 'replacement-login' },
      }),
    );
  }
}

describe('reviewed DIS-196 lifecycle regressions', () => {
  it.each([false, true])(
    'uses the current name reader for a pending membership response (refresh=%s)',
    async (refresh) => {
      const { api, pending, original, replacement, result, rerender } =
        readerReplacement(refresh);
      let refreshWork: Promise<void> | undefined;
      if (refresh) {
        await waitFor(() =>
          expect(result.current.members[0]?.displayName).toBe('Alex'),
        );
        api.listMembers.mockReturnValueOnce(pending.promise);
        act(() => {
          refreshWork = result.current.refresh();
        });
      }
      const requestCount = refresh ? 2 : 1;
      await waitFor(() =>
        expect(api.listMembers).toHaveBeenCalledTimes(requestCount),
      );
      const signal = api.listMembers.mock.calls[requestCount - 1][3];
      rerender({ reader: replacement });
      expect(signal.aborted).toBe(false);
      expect(api.listMembers).toHaveBeenCalledTimes(requestCount);
      if (!refresh) expect(replacement).not.toHaveBeenCalled();
      await act(async () => {
        pending.resolve({ members: [thirdMember], nextCursor: null });
        await refreshWork;
      });
      await waitFor(() =>
        expect(result.current.members[0]?.displayName).toBe(
          'Replacement reader',
        ),
      );
      expect(original).toHaveBeenCalledTimes(refresh ? 1 : 0);
      expect(replacement).toHaveBeenLastCalledWith(
        [thirdMember.userId],
        expect.any(AbortSignal),
      );
      expect(result.current.members).toEqual([
        { ...thirdMember, displayName: 'Replacement reader' },
      ]);
      expect(api.listMembers).toHaveBeenCalledTimes(requestCount);
    },
  );

  it.each(['role', 'server', 'login', 'reader', 'refresh', 'unmount'] as const)(
    'makes a retained name retry inert after %s retirement',
    async (change) => {
      const context = retryRetirement();
      const { api, original, replacement, result } = context;
      await waitFor(() => expect(original).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(result.current.namesLoading).toBe(false));
      const retiredRetry = result.current.retryNames;
      await retireRetryScope(context, change);
      if (change !== 'unmount') {
        await waitFor(() => expect(result.current.loaded).toBe(true));
        await waitFor(() => expect(result.current.namesLoading).toBe(false));
        expect(result.current.members[0]?.userId).toBe(
          ['role', 'server', 'login'].includes(change)
            ? thirdMember.userId
            : member.userId,
        );
      }
      const counts = [
        api.listMembers.mock.calls.length,
        original.mock.calls.length,
        replacement.mock.calls.length,
      ];
      const replacementState = result.current;
      await act(async () => {
        const retiredWork = retiredRetry();
        expect(retiredWork).toBeInstanceOf(Promise);
        await expect(retiredWork).resolves.toBeUndefined();
      });
      expect.soft(api.listMembers).toHaveBeenCalledTimes(counts[0]);
      expect.soft(original).toHaveBeenCalledTimes(counts[1]);
      expect.soft(replacement).toHaveBeenCalledTimes(counts[2]);
      expect.soft(result.current).toBe(replacementState);
      if (change !== 'unmount') {
        const liveReader = change === 'reader' ? replacement : original;
        const liveCount = liveReader.mock.calls.length;
        await act(async () => {
          await result.current.retryNames();
        });
        expect(liveReader).toHaveBeenCalledTimes(liveCount + 1);
      }
    },
  );
});

describe('named role assignments (pending DIS-196 implementation)', () => {
  it('joins distinct display names by account ID rather than Users response order', async () => {
    const reader = namesReader().mockResolvedValueOnce(
      new Map([
        [thirdMember.userId, 'Second account'],
        [member.userId, 'First account'],
      ]),
    );
    const { result } = mount(memberService(), reader);
    await waitFor(() =>
      expect(result.current.members[0]?.displayName).toBe('First account'),
    );
    expect(result.current.members).toEqual([
      { ...member, displayName: 'First account' },
      { ...thirdMember, displayName: 'Second account' },
    ]);
  });
  it('does nothing before selection, including name retry and member actions', async () => {
    const api = memberService();
    const reader = namesReader();
    const { result } = renderHook(() =>
      useNamedRoleMembers(serverId, null, api, reader),
    );
    expect(result.current).toMatchObject({
      members: [],
      loaded: false,
      loading: false,
      loadingMore: false,
      namesLoading: false,
      namesError: undefined,
      hasMore: false,
    });
    await act(async () => {
      await result.current.retryNames();
      await result.current.refresh();
      await result.current.loadMore();
    });
    expect(api.listMembers).not.toHaveBeenCalled();
    expect(reader).not.toHaveBeenCalled();
  });

  it('does not resolve any IDs before the membership read authorizes them', async () => {
    const api = memberService();
    const first = deferred<RoleMemberPage>();
    const names = deferred<ReadonlyMap<string, string>>();
    api.listMembers.mockReturnValueOnce(first.promise);
    const reader = namesReader().mockReturnValueOnce(names.promise);
    const { result } = mount(api, reader);
    expect(result.current.loading).toBe(true);
    expect(reader).not.toHaveBeenCalled();
    await act(async () =>
      first.resolve({ members: [member], nextCursor: null }),
    );
    await waitFor(() => expect(reader).toHaveBeenCalledTimes(1));
    expect(result.current).toMatchObject({
      members: [member],
      loaded: true,
      loading: false,
      namesLoading: true,
      namesError: undefined,
      error: undefined,
    });
    await act(async () => names.resolve(new Map([[member.userId, 'Sam']])));
    expect(result.current.members).toEqual([{ ...member, displayName: 'Sam' }]);
    expect(result.current.namesLoading).toBe(false);
  });

  it('deduplicates account lookups without collapsing memberships or equal names, preserving Servers order', async () => {
    const api = memberService();
    const input = [member, secondMember, thirdMember];
    api.listMembers.mockResolvedValueOnce({ members: input, nextCursor: null });
    const { result, reader } = mount(api);
    await waitFor(() => expect(result.current.namesLoading).toBe(false));
    await waitFor(() =>
      expect(result.current.members[0]?.displayName).toBe('Alex'),
    );
    expect(reader).toHaveBeenCalledExactlyOnceWith(
      [member.userId, thirdMember.userId],
      expect.any(AbortSignal),
    );
    expect(result.current.members).toEqual(
      input.map((row) => ({ ...row, displayName: 'Alex' })),
    );
    expect(input).toEqual([member, secondMember, thirdMember]);
    expect(member).not.toHaveProperty('displayName');
  });

  it('retains omitted profiles as unnamed rows and retries only missing names', async () => {
    const reader = namesReader()
      .mockResolvedValueOnce(new Map([[member.userId, 'Found']]))
      .mockResolvedValueOnce(new Map([[thirdMember.userId, 'Recovered']]));
    const { result, api } = mount(memberService(), reader);
    await waitFor(() =>
      expect(result.current.members[0]?.displayName).toBe('Found'),
    );
    expect(result.current.members[1]).toEqual(thirdMember);
    await act(async () => result.current.retryNames());
    await waitFor(() =>
      expect(result.current.members[1]?.displayName).toBe('Recovered'),
    );
    expect(reader).toHaveBeenLastCalledWith(
      [thirdMember.userId],
      expect.any(AbortSignal),
    );
    expect(result.current.members[0]?.displayName).toBe('Found');
    expect(api.listMembers).toHaveBeenCalledTimes(1);
  });

  it('keeps raw name failures out of membership errors and serializes name-only retries', async () => {
    const pending = deferred<ReadonlyMap<string, string>>();
    const reader = namesReader()
      .mockRejectedValueOnce(new Error('private-provider-detail'))
      .mockReturnValueOnce(pending.promise);
    const { result, api } = mount(memberService(), reader);
    await waitFor(() =>
      expect(result.current.namesError).toEqual(expect.any(String)),
    );
    expect(result.current.namesError).not.toContain('private-provider-detail');
    expect(result.current.members).toEqual([member, thirdMember]);
    expect(result.current.error).toBeUndefined();
    expect(result.current.loaded).toBe(true);
    act(() => {
      void result.current.retryNames();
      void result.current.retryNames();
    });
    expect(reader).toHaveBeenCalledTimes(2);
    expect(result.current.namesLoading).toBe(true);
    await act(async () =>
      pending.resolve(new Map([[member.userId, 'Recovered']])),
    );
    expect(result.current.namesError).toBeUndefined();
    expect(api.listMembers).toHaveBeenCalledTimes(1);
  });

  it('looks up only newly appended IDs, including cached omissions, and does not prefetch the next page', async () => {
    const api = memberService();
    api.listMembers
      .mockResolvedValueOnce({
        members: [member],
        nextCursor: member.membershipId,
      })
      .mockResolvedValueOnce({
        members: [secondMember, thirdMember],
        nextCursor: thirdMember.membershipId,
      });
    const reader = namesReader()
      .mockResolvedValueOnce(new Map())
      .mockResolvedValueOnce(new Map([[thirdMember.userId, 'New page']]));
    const { result } = mount(api, reader);
    await waitFor(() => expect(reader).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.namesLoading).toBe(false));
    expect(api.listMembers).toHaveBeenCalledTimes(1);
    await act(async () => result.current.loadMore());
    await waitFor(() =>
      expect(result.current.members[2]?.displayName).toBe('New page'),
    );
    expect(reader).toHaveBeenNthCalledWith(
      2,
      [thirdMember.userId],
      expect.any(AbortSignal),
    );
    expect(result.current.members).toEqual([
      member,
      secondMember,
      { ...thirdMember, displayName: 'New page' },
    ]);
    expect(result.current.hasMore).toBe(true);
    expect(api.listMembers).toHaveBeenCalledTimes(2);
  });

  it('does not lose appended rows when an earlier name batch finishes after continuation', async () => {
    const api = memberService();
    api.listMembers
      .mockResolvedValueOnce({
        members: [member],
        nextCursor: member.membershipId,
      })
      .mockResolvedValueOnce({ members: [thirdMember], nextCursor: null });
    const firstNames = deferred<ReadonlyMap<string, string>>();
    const reader = namesReader().mockReturnValueOnce(firstNames.promise);
    const { result } = mount(api, reader);
    await waitFor(() => expect(reader).toHaveBeenCalledTimes(1));
    await act(async () => result.current.loadMore());
    await act(async () =>
      firstNames.resolve(new Map([[member.userId, 'First']])),
    );
    await waitFor(() =>
      expect(result.current.members[1]?.displayName).toBe('Alex'),
    );
    expect(result.current.members).toEqual([
      { ...member, displayName: 'First' },
      { ...thirdMember, displayName: 'Alex' },
    ]);
    expect(reader).toHaveBeenLastCalledWith(
      [thirdMember.userId],
      expect.any(AbortSignal),
    );
  });

  it('refreshes names even for unchanged assignments and replaces removed rows', async () => {
    const api = memberService();
    api.listMembers
      .mockResolvedValueOnce({
        members: [member, thirdMember],
        nextCursor: null,
      })
      .mockResolvedValueOnce({ members: [member], nextCursor: null });
    const reader = namesReader()
      .mockResolvedValueOnce(
        new Map([
          [member.userId, 'Before'],
          [thirdMember.userId, 'Removed'],
        ]),
      )
      .mockResolvedValueOnce(new Map([[member.userId, 'After']]));
    const { result } = mount(api, reader);
    await waitFor(() =>
      expect(result.current.members[0]?.displayName).toBe('Before'),
    );
    await act(async () => result.current.refresh());
    await waitFor(() =>
      expect(result.current.members).toEqual([
        { ...member, displayName: 'After' },
      ]),
    );
    expect(api.listMembers).toHaveBeenLastCalledWith(
      serverId,
      roleId,
      null,
      expect.any(AbortSignal),
    );
    expect(reader).toHaveBeenLastCalledWith(
      [member.userId],
      expect.any(AbortSignal),
    );
  });

  it('keeps named observations on transient refresh failure without resolving names again', async () => {
    const api = memberService();
    api.listMembers.mockRejectedValueOnce(new RoleError('service_unavailable'));
    const { result, reader } = mount(api);
    await waitFor(() =>
      expect(result.current.error?.code).toBe('service_unavailable'),
    );
    expect(reader).not.toHaveBeenCalled();
    await act(async () => result.current.refresh());
    await waitFor(() =>
      expect(result.current.members[0]?.displayName).toBe('Alex'),
    );
    api.listMembers.mockRejectedValueOnce(new RoleError('network_error'));
    await act(async () => result.current.refresh());
    expect(result.current).toMatchObject({
      stale: true,
      error: { code: 'network_error' },
    });
    expect(result.current.members[0]?.displayName).toBe('Alex');
    expect(reader).toHaveBeenCalledTimes(1);
  });

  it('does not query names for successful empty assignments or a denied initial read', async () => {
    const api = memberService();
    api.listMembers
      .mockRejectedValueOnce(new RoleError('forbidden'))
      .mockResolvedValueOnce({ members: [], nextCursor: null });
    const { result, reader } = mount(api);
    await waitFor(() => expect(result.current.error?.code).toBe('forbidden'));
    expect(result.current.loaded).toBe(false);
    await act(async () => result.current.refresh());
    expect(result.current).toMatchObject({
      members: [],
      loaded: true,
      namesLoading: false,
      namesError: undefined,
    });
    expect(reader).not.toHaveBeenCalled();
  });

  it('suppresses both readers without an active local session', async () => {
    clearActiveSession();
    const { result, api, reader } = mount();
    await waitFor(() =>
      expect(result.current.error?.code).toBe('session_expired'),
    );
    await act(async () => result.current.retryNames());
    expect(api.listMembers).not.toHaveBeenCalled();
    expect(reader).not.toHaveBeenCalled();
  });

  it.each(['forbidden', 'unavailable', 'session_expired'] as const)(
    'clears protected rows and cancels names after membership %s',
    async (code) => {
      const api = memberService();
      const late = deferred<ReadonlyMap<string, string>>();
      const reader = namesReader().mockReturnValueOnce(late.promise);
      const { result } = mount(api, reader);
      await waitFor(() => expect(reader).toHaveBeenCalledTimes(1));
      api.listMembers.mockRejectedValueOnce(new RoleError(code));
      await act(async () => result.current.refresh());
      expect(result.current).toMatchObject({
        members: [],
        loaded: false,
        error: { code },
        namesLoading: false,
        namesError: undefined,
      });
      expect(reader.mock.calls[0][1].aborted).toBe(true);
      await act(async () =>
        late.resolve(new Map([[member.userId, 'Retired']])),
      );
      expect(result.current.members).toEqual([]);
      await act(async () => result.current.retryNames());
      expect(reader).toHaveBeenCalledTimes(1);
    },
  );

  it('stops continuation after invalid cursor but keeps named stale rows until explicit refresh', async () => {
    const api = memberService();
    api.listMembers
      .mockResolvedValueOnce({
        members: [member],
        nextCursor: member.membershipId,
      })
      .mockRejectedValueOnce(new RoleError('invalid_cursor'));
    const { result, reader } = mount(api);
    await waitFor(() =>
      expect(result.current.members[0]?.displayName).toBe('Alex'),
    );
    await act(async () => result.current.loadMore());
    expect(result.current).toMatchObject({
      stale: true,
      hasMore: false,
      error: { code: 'invalid_cursor' },
    });
    expect(result.current.members[0]?.displayName).toBe('Alex');
    await act(async () => result.current.loadMore());
    expect(api.listMembers).toHaveBeenCalledTimes(2);
    expect(reader).toHaveBeenCalledTimes(1);
    await act(async () => result.current.refresh());
    await waitFor(() => expect(reader).toHaveBeenCalledTimes(2));
    expect(result.current.error).toBeUndefined();
  });
});

describe('name observation lifecycle', () => {
  it.each(
    (
      [
        'role',
        'server',
        'adapter',
        'reader',
        'login',
        'user',
        'logout',
        'deselect',
      ] as const
    ).flatMap((change) =>
      (['success', 'failure'] as const).map(
        (completion) => [change, completion] as const,
      ),
    ),
  )(
    'clears names after %s replacement and ignores late %s',
    async (change, completion) => {
      const api = memberService();
      const old = deferred<ReadonlyMap<string, string>>();
      const newer = deferred<ReadonlyMap<string, string>>();
      const reader = namesReader()
        .mockReturnValueOnce(old.promise)
        .mockReturnValue(newer.promise);
      const nextApi = memberService();
      const nextReader = namesReader().mockReturnValue(newer.promise);
      const initialProps = {
        server: serverId,
        selected: roleId as string | null,
        api,
        reader,
      };
      const { result, rerender } = renderHook(
        (props) =>
          useNamedRoleMembers(
            props.server,
            props.selected,
            props.api,
            props.reader,
          ),
        { initialProps },
      );
      await waitFor(() => expect(reader).toHaveBeenCalledTimes(1));
      act(() => {
        if (change === 'login' || change === 'user')
          setActiveSession({
            ...session,
            identity: {
              ...session.identity,
              ...(change === 'login'
                ? { sessionId: 'new-login' }
                : { userId: 'new-user' }),
            },
          });
        else if (change === 'logout') clearActiveSession();
        else
          rerender({
            ...initialProps,
            ...(change === 'role' ? { selected: secondRoleId } : {}),
            ...(change === 'deselect' ? { selected: null } : {}),
            ...(change === 'server' ? { server: otherServerId } : {}),
            ...(change === 'adapter' ? { api: nextApi } : {}),
            ...(change === 'reader' ? { reader: nextReader } : {}),
          });
      });
      expect(reader.mock.calls[0][1].aborted).toBe(true);
      expect(
        result.current.members.every((row) => row.displayName === undefined),
      ).toBe(true);
      await act(async () => {
        if (completion === 'success')
          old.resolve(new Map([[member.userId, 'Retired']]));
        else old.reject(new Error('private-retired-provider'));
      });
      expect(
        result.current.members.some((row) => row.displayName === 'Retired'),
      ).toBe(false);
      expect(result.current.namesError).toBeUndefined();
      if (change === 'logout' || change === 'deselect') {
        expect(result.current.members).toEqual([]);
        expect(result.current.namesLoading).toBe(false);
      } else {
        await waitFor(() => expect(result.current.namesLoading).toBe(true));
        await act(async () => newer.reject(new Error('private-new-provider')));
        expect(result.current.namesError).toEqual(expect.any(String));
        expect(result.current.namesError).not.toContain('private-new-provider');
      }
    },
  );

  it('aborts names on unmount and accepts a late rejection without an unhandled error', async () => {
    const late = deferred<ReadonlyMap<string, string>>();
    const reader = namesReader().mockReturnValueOnce(late.promise);
    const { unmount } = mount(memberService(), reader);
    await waitFor(() => expect(reader).toHaveBeenCalledTimes(1));
    unmount();
    expect(reader.mock.calls[0][1].aborted).toBe(true);
    await act(async () => late.reject(new Error('retired')));
  });

  it('retires unresolved names on refresh and ignores their late result', async () => {
    const old = deferred<ReadonlyMap<string, string>>();
    const reader = namesReader().mockReturnValueOnce(old.promise);
    const { result } = mount(memberService(), reader);
    await waitFor(() => expect(reader).toHaveBeenCalledTimes(1));
    await act(async () => result.current.refresh());
    await waitFor(() =>
      expect(result.current.members[0]?.displayName).toBe('Alex'),
    );
    expect(reader.mock.calls[0][1].aborted).toBe(true);
    await act(async () => old.resolve(new Map([[member.userId, 'Retired']])));
    expect(result.current.members[0]?.displayName).toBe('Alex');
  });

  it('preserves completed names and active names work across token renewal', async () => {
    const late = deferred<ReadonlyMap<string, string>>();
    const reader = namesReader().mockReturnValueOnce(late.promise);
    const { result, api } = mount(memberService(), reader);
    await waitFor(() => expect(reader).toHaveBeenCalledTimes(1));
    act(() =>
      setActiveSession({ ...session, accessToken: 'renewed-test-access' }),
    );
    expect(reader.mock.calls[0][1].aborted).toBe(false);
    expect(result.current.members).toEqual([member, thirdMember]);
    await act(async () => late.resolve(new Map([[member.userId, 'Kept']])));
    act(() => setActiveSession({ ...session, accessToken: 'renewed-again' }));
    expect(result.current.members[0]?.displayName).toBe('Kept');
    expect(api.listMembers).toHaveBeenCalledTimes(1);
    expect(reader).toHaveBeenCalledTimes(1);
  });

  it('uses the renewed bearer on a later name lookup without replacing the login scope', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        Response.json([{ user_id: member.userId, name: 'Gateway name' }]),
      );
    const api = memberService();
    api.listMembers.mockResolvedValue({ members: [member], nextCursor: null });
    const reader = createGatewayProfileNamesReader(
      'https://gateway.test',
      fetcher,
    );
    const { result } = renderHook(() =>
      useNamedRoleMembers(serverId, roleId, api, reader),
    );
    await waitFor(() =>
      expect(result.current.members[0]?.displayName).toBe('Gateway name'),
    );
    act(() =>
      setActiveSession({ ...session, accessToken: 'renewed-name-bearer' }),
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(async () => result.current.refresh());
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    expect(
      new Headers(fetcher.mock.calls[1][1]?.headers).get('Authorization'),
    ).toBe('Bearer renewed-name-bearer');
  });
});

it('refreshes custom status in role member summaries without duplicating identity lookup', async () => {
  const reader = namesReader();
  let status = 'Busy';
  const summaries = vi.fn(
    async (ids: readonly string[]) =>
      new Map(
        ids.map((id) => [
          id,
          { displayName: 'Alex', avatarUrl: null, customStatus: status },
        ]),
      ),
  );
  Object.assign(reader, { readSummaries: summaries });
  const { result } = mount(memberService(), reader);
  await waitFor(() =>
    expect(result.current.members[0]?.customStatus).toBe('Busy'),
  );
  status = '';
  act(() => refreshProfileSummaries(true));
  await waitFor(() => expect(result.current.members[0]?.customStatus).toBe(''));
  expect(reader).not.toHaveBeenCalled();
});
