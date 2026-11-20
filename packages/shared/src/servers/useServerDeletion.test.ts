import { act, cleanup, renderHook } from '@testing-library/react';
import { StrictMode, useEffect } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { deferred, session } from '../notifications/unreadLive.test-support';
import { mockServersAdapter } from './mockServersAdapter';
import { ServerError, type ServersAdapter } from './servers';
import {
  ServerDeletionError,
  type ServerDeletionOperation,
  type ServerDeletionAdapter,
} from './serverDeletion';
import { isServerRetired } from './serverRetirement';
import { useServerDeletion } from './useServerDeletion';

const serverId = '00000000-0000-4000-8000-000000000025';
const memberId = '00000000-0000-4000-8000-000000000001';
const pending: ServerDeletionOperation = {
  serverId,
  deletionEventId: '00000000-0000-4000-8000-000000000302',
  accessVersion: '9007199254740993',
  requestedAt: '2026-10-19T21:00:00Z',
  status: 'pending',
  completedAt: null,
};
const completed: ServerDeletionOperation = {
  ...pending,
  status: 'completed',
  completedAt: '2026-10-19T21:00:08Z',
};
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

function harness(initialReferences: string[] = []) {
  const references = new Set(initialReferences);
  const store = {
    read: vi.fn(async (_user: string) => [...references]),
    remember: vi.fn(async (_user: string, id: string) => {
      references.add(id);
    }),
    forget: vi.fn(async (_user: string, id: string) => {
      references.delete(id);
    }),
  };
  const servers = {
    ...mockServersAdapter,
    open: vi.fn(async () => ({
      id: serverId,
      name: 'Study group',
      ownerMembershipId: memberId,
      orderVersion: '1',
      categories: [],
      channels: [],
    })),
    membership: {
      current: vi.fn(async () => ({
        serverId,
        membershipId: memberId,
        isOwner: true,
      })),
      leave: vi.fn(),
    },
    deletion: {
      confirm: vi
        .fn<ServerDeletionAdapter['confirm']>()
        .mockResolvedValue(pending),
      status: vi
        .fn<ServerDeletionAdapter['status']>()
        .mockResolvedValue(pending),
    },
  };
  const terminal = vi.fn();
  const hook = renderHook(
    ({ id, adapter, recovery }) =>
      useServerDeletion(id, adapter, recovery, terminal),
    {
      initialProps: {
        id: serverId,
        adapter: servers as ServersAdapter,
        recovery: store,
      },
    },
  );
  const open = () =>
    act(async () => {
      await hook.result.current.open();
    });
  const edit = (name = 'Study group') =>
    act(() => hook.result.current.editConfirmation(name));
  const confirm = () =>
    act(async () => {
      await hook.result.current.confirm();
    });
  const check = () =>
    act(async () => {
      await hook.result.current.checkStatus();
    });
  return {
    hook,
    store,
    servers,
    terminal,
    references,
    open,
    edit,
    confirm,
    check,
  };
}

it('requires explicit matching confirmation, and cancel sends nothing', async () => {
  const h = harness();
  await h.open();
  expect(h.hook.result.current).toMatchObject({
    phase: 'confirming',
    confirmation: '',
    isOwner: true,
  });
  await h.confirm();
  expect(h.hook.result.current.phase).toBe('invalid_confirmation');
  h.edit('study group');
  await h.confirm();
  h.edit('Study\tgroup');
  await h.confirm();
  h.edit('Study group');
  act(() => h.hook.result.current.cancel());
  expect(h.hook.result.current.phase).toBe('closed');
  expect(h.servers.deletion.confirm).not.toHaveBeenCalled();
  expect(h.store.remember).not.toHaveBeenCalled();
  expect(h.terminal).not.toHaveBeenCalled();
});

it('saves before POST, serializes duplicate clicks and keeps pending distinct from completed', async () => {
  const h = harness();
  const save = deferred<void>();
  h.store.remember.mockImplementationOnce(async (_user, id) => {
    await save.promise;
    h.references.add(id);
  });
  await h.open();
  h.edit('\u0085Study group\u0085');
  let first!: Promise<void>;
  act(() => {
    first = h.hook.result.current.confirm();
    void h.hook.result.current.confirm();
    void h.hook.result.current.checkStatus();
    h.hook.result.current.editConfirmation('edited');
  });
  expect(h.hook.result.current.phase).toBe('submitting');
  expect(h.servers.deletion.confirm).not.toHaveBeenCalled();
  await act(async () => {
    save.resolve();
    await first;
  });
  expect(h.servers.deletion.confirm).toHaveBeenCalledTimes(1);
  expect(h.servers.deletion.confirm).toHaveBeenCalledWith(
    serverId,
    { confirmServerName: '\u0085Study group\u0085' },
    expect.any(AbortSignal),
  );
  expect(h.hook.result.current).toMatchObject({
    phase: 'accepted_pending',
    operation: pending,
  });
  expect(h.references.has(serverId)).toBe(true);
  expect(isServerRetired(serverId)).toBe(true);
  await h.check();
  expect(h.terminal).toHaveBeenCalledTimes(1);
  h.servers.deletion.status.mockResolvedValue(completed);
  await h.check();
  expect(h.hook.result.current.phase).toBe('completed');
  expect(h.references.size).toBe(0);
  expect(h.terminal).toHaveBeenCalledTimes(1);
  act(() => h.hook.result.current.cancel());
  await h.open();
  expect(h.hook.result.current.phase).toBe('completed');
  expect(h.servers.deletion.confirm).toHaveBeenCalledTimes(1);
});

it('prevents POST on recovery storage failure and keeps editable consent', async () => {
  const h = harness();
  h.store.remember.mockRejectedValueOnce(new Error('private storage failure'));
  await h.open();
  h.edit();
  await h.confirm();
  expect(h.hook.result.current).toMatchObject({
    phase: 'confirming',
    confirmation: 'Study group',
    error: { code: 'recovery_storage_unavailable' },
  });
  expect(h.servers.deletion.confirm).not.toHaveBeenCalled();
});

it.each([false, true])(
  'cancels before sending and preserves an older reference: %s',
  async (older) => {
    const h = harness(older ? [serverId] : []);
    const save = deferred<void>();
    h.store.remember.mockImplementationOnce(async (_user, id) => {
      await save.promise;
      h.references.add(id);
    });
    await h.open();
    h.edit();
    let request!: Promise<void>;
    act(() => {
      request = h.hook.result.current.confirm();
    });
    await act(async () => {
      await Promise.resolve();
    });
    act(() => h.hook.result.current.cancel());
    await act(async () => {
      save.resolve();
      await request;
    });
    expect(h.servers.deletion.confirm).not.toHaveBeenCalled();
    expect(h.references.has(serverId)).toBe(older);
  },
);

it.each([false, true])(
  'finishes canceled unsent cleanup before preparing a replacement intent (store replaced: %s)',
  async (replaceStore) => {
    const h = harness();
    const save = deferred<void>();
    const forget = deferred<void>();
    h.store.remember.mockImplementationOnce(async (_user, id) => {
      await save.promise;
      h.references.add(id);
    });
    h.store.forget.mockImplementationOnce(async (_user, id) => {
      await forget.promise;
      h.references.delete(id);
    });
    await h.open();
    h.edit();
    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = h.hook.result.current.confirm();
    });
    await act(async () => {
      await Promise.resolve();
    });
    act(() => h.hook.result.current.cancel());
    if (replaceStore)
      h.hook.rerender({
        id: serverId,
        adapter: h.servers,
        recovery: { ...h.store },
      });
    await h.open();
    h.edit();
    act(() => {
      second = h.hook.result.current.confirm();
    });
    await act(async () => {
      save.resolve();
      await Promise.resolve();
    });
    expect(h.servers.deletion.confirm).not.toHaveBeenCalled();
    await act(async () => {
      forget.resolve();
      await first;
      await second;
    });
    expect(h.references.has(serverId)).toBe(true);
    expect(h.servers.deletion.confirm).toHaveBeenCalledTimes(1);
  },
);

it.each([
  'owner_required',
  'server_unavailable',
  'invalid_confirmation',
  'session_expired',
] as const)('handles definitive %s without a terminal claim', async (code) => {
  const h = harness();
  h.servers.deletion.confirm.mockRejectedValueOnce(
    new ServerDeletionError(code),
  );
  await h.open();
  h.edit();
  await h.confirm();
  expect(h.hook.result.current.phase).toBe(
    code === 'invalid_confirmation' ? 'invalid_confirmation' : 'denied',
  );
  expect(h.references.size).toBe(0);
  expect(h.terminal).not.toHaveBeenCalled();
  if (code === 'invalid_confirmation') {
    expect(h.servers.open).toHaveBeenCalledTimes(2);
    expect(h.hook.result.current.confirmation).toBe('');
  }
});

it('preserves an older unresolved reference after a definitive rejection', async () => {
  const h = harness([serverId]);
  h.servers.deletion.confirm.mockRejectedValueOnce(
    new ServerDeletionError('owner_required'),
  );
  await h.open();
  h.edit();
  await h.confirm();
  expect(h.store.forget).not.toHaveBeenCalled();
  expect(h.references.has(serverId)).toBe(true);
});

it('denies non-owners and refuses incoherent owner membership reads', async () => {
  const h = harness();
  h.servers.membership.current.mockResolvedValueOnce({
    serverId,
    membershipId: '00000000-0000-4000-8000-000000000002',
    isOwner: false,
  });
  await h.open();
  h.edit();
  await h.confirm();
  expect(h.hook.result.current.phase).toBe('denied');
  expect(h.servers.deletion.confirm).not.toHaveBeenCalled();
  h.servers.membership.current.mockResolvedValueOnce({
    serverId,
    membershipId: '00000000-0000-4000-8000-000000000002',
    isOwner: true,
  });
  await h.open();
  expect(h.hook.result.current).toMatchObject({
    phase: 'loading',
    isOwner: null,
    error: { code: 'recovery_unavailable' },
  });
  await h.open();
  expect(h.hook.result.current.phase).toBe('confirming');
});

it('refreshes changed names after 409 without filling or automatically resending confirmation', async () => {
  const h = harness();
  await h.open();
  h.edit();
  h.servers.open.mockResolvedValue({
    ...(await h.servers.open()),
    name: 'Study group II',
  });
  h.servers.deletion.confirm.mockRejectedValueOnce(
    new ServerDeletionError('invalid_confirmation'),
  );
  await h.confirm();
  expect(h.hook.result.current).toMatchObject({
    phase: 'invalid_confirmation',
    serverName: 'Study group II',
    confirmation: '',
  });
  await h.confirm();
  expect(h.servers.deletion.confirm).toHaveBeenCalledTimes(1);
});

it('keeps loss/malformed success uncertain, and never interprets a recovery 404 as success', async () => {
  const h = harness();
  h.servers.deletion.confirm.mockResolvedValueOnce({
    ...pending,
    accessVersion: '01',
  });
  await h.open();
  h.edit();
  await h.confirm();
  expect(h.hook.result.current.phase).toBe('outcome_uncertain');
  expect(h.terminal).not.toHaveBeenCalled();
  h.servers.deletion.status.mockRejectedValueOnce(
    new ServerDeletionError('recovery_unavailable'),
  );
  await h.check();
  expect(h.hook.result.current).toMatchObject({
    phase: 'outcome_uncertain',
    operation: null,
    checking: false,
    error: { code: 'recovery_unavailable' },
  });
  expect(h.references.has(serverId)).toBe(true);
  await h.confirm();
  expect(h.servers.deletion.confirm).toHaveBeenCalledTimes(1);
});

it.each([
  { ...pending, deletionEventId: '00000000-0000-4000-8000-000000000099' },
  { ...pending, accessVersion: '2' },
  { ...pending, requestedAt: '2026-10-19T21:00:01Z' },
  pending,
])(
  'preserves completed knowledge on conflicting/regressing checks',
  async (operation) => {
    const h = harness();
    h.servers.deletion.status
      .mockResolvedValueOnce(completed)
      .mockResolvedValueOnce(operation);
    await h.check();
    await h.check();
    expect(h.hook.result.current).toMatchObject({
      phase: 'completed',
      operation: completed,
      error: { code: 'recovery_unavailable' },
    });
    expect(h.terminal).toHaveBeenCalledTimes(1);
  },
);

it('preserves pending on failed checks, and completed when locator removal fails', async () => {
  const h = harness();
  await h.check();
  h.servers.deletion.status.mockRejectedValueOnce(
    new ServerDeletionError('session_expired'),
  );
  await h.check();
  expect(h.hook.result.current).toMatchObject({
    phase: 'accepted_pending',
    operation: pending,
    error: { code: 'session_expired' },
  });
  h.servers.deletion.status.mockResolvedValueOnce(completed);
  h.store.forget.mockRejectedValueOnce(new Error('private storage failure'));
  await h.check();
  expect(h.hook.result.current).toMatchObject({
    phase: 'completed',
    error: null,
  });
});

it.each([
  'server',
  'adapter',
  'store',
  'logout',
  'login',
  'account',
  'unmount',
  'cancel',
] as const)(
  'retires ignored-abort response and cleanup on %s',
  async (change) => {
    const h = harness();
    const response = deferred<ServerDeletionOperation>();
    h.servers.deletion.confirm.mockReturnValueOnce(response.promise);
    await h.open();
    h.edit();
    let request!: Promise<void>;
    act(() => {
      request = h.hook.result.current.confirm();
    });
    await act(async () => {
      await Promise.resolve();
    });
    const old = h.hook.result.current;
    if (change === 'server')
      h.hook.rerender({
        id: '00000000-0000-4000-8000-000000000099',
        adapter: h.servers,
        recovery: h.store,
      });
    if (change === 'adapter')
      h.hook.rerender({
        id: serverId,
        adapter: { ...h.servers },
        recovery: h.store,
      });
    if (change === 'store')
      h.hook.rerender({
        id: serverId,
        adapter: h.servers,
        recovery: { ...h.store },
      });
    if (change === 'logout') act(clearActiveSession);
    if (change === 'login')
      act(() =>
        setActiveSession({
          ...session,
          identity: { ...session.identity, sessionId: 'replacement' },
        }),
      );
    if (change === 'account')
      act(() =>
        setActiveSession({
          ...session,
          identity: { ...session.identity, userId: 'another-user' },
        }),
      );
    if (change === 'unmount') h.hook.unmount();
    if (change === 'cancel') act(() => h.hook.result.current.cancel());
    await act(async () => {
      response.resolve(completed);
      await request;
    });
    expect(h.terminal).not.toHaveBeenCalled();
    expect(h.store.forget).not.toHaveBeenCalled();
    expect(h.references.has(serverId)).toBe(true);
    if (!['cancel', 'unmount'].includes(change)) {
      await act(async () => {
        await old.open();
        await old.confirm();
        await old.checkStatus();
        old.cancel();
      });
      expect(h.servers.deletion.status).not.toHaveBeenCalled();
    }
  },
);

it('retains intent on same-session token renewal', async () => {
  const h = harness();
  const response = deferred<ServerDeletionOperation>();
  h.servers.deletion.confirm.mockReturnValueOnce(response.promise);
  await h.open();
  h.edit();
  let request!: Promise<void>;
  act(() => {
    request = h.hook.result.current.confirm();
  });
  await act(async () => {
    await Promise.resolve();
  });
  act(() => setActiveSession({ ...session, accessToken: 'renewed' }));
  await act(async () => {
    response.resolve(pending);
    await request;
  });
  expect(h.hook.result.current.phase).toBe('accepted_pending');
  expect(h.terminal).toHaveBeenCalledTimes(1);
});

it.each(['logout', 'server', 'unmount'] as const)(
  'retires a pending storage continuation before POST on %s',
  async (change) => {
    const h = harness();
    const save = deferred<void>();
    h.store.remember.mockImplementationOnce(async (_user, id) => {
      await save.promise;
      h.references.add(id);
    });
    await h.open();
    h.edit();
    let request!: Promise<void>;
    act(() => {
      request = h.hook.result.current.confirm();
    });
    await act(async () => {
      await Promise.resolve();
    });
    if (change === 'logout') act(clearActiveSession);
    if (change === 'server')
      h.hook.rerender({
        id: '00000000-0000-4000-8000-000000000099',
        adapter: h.servers,
        recovery: h.store,
      });
    if (change === 'unmount') h.hook.unmount();
    await act(async () => {
      save.resolve();
      await request;
    });
    expect(h.servers.deletion.confirm).not.toHaveBeenCalled();
    expect(h.references.size).toBe(0);
    expect(h.terminal).not.toHaveBeenCalled();
  },
);

it('preserves acknowledged acceptance if a platform retirement callback throws', async () => {
  const h = harness();
  h.terminal.mockImplementation(() => {
    throw new Error('platform failure');
  });
  await h.open();
  h.edit();
  await h.confirm();
  expect(h.hook.result.current).toMatchObject({
    phase: 'accepted_pending',
    operation: pending,
  });
  expect(h.references.has(serverId)).toBe(true);
});

it('lets a new same-requester login explicitly recover without membership, name or event ID', async () => {
  const h = harness([serverId]);
  h.hook.unmount();
  act(() => {
    clearActiveSession();
    setActiveSession({
      ...session,
      identity: { ...session.identity, sessionId: 'new-login' },
    });
  });
  h.servers.open.mockRejectedValue(new ServerError('Unavailable', false, true));
  const hook = renderHook(() =>
    useServerDeletion(serverId, h.servers, h.store, h.terminal),
  );
  expect(h.servers.deletion.status).not.toHaveBeenCalled();
  await act(async () => {
    await hook.result.current.checkStatus();
  });
  expect(hook.result.current.phase).toBe('accepted_pending');
  expect(h.servers.open).not.toHaveBeenCalled();
  expect(h.servers.membership.current).not.toHaveBeenCalled();
  expect(h.servers.deletion.confirm).not.toHaveBeenCalled();
});

it('reads ownership again after React replays its effect', async () => {
  const servers = {
    ...mockServersAdapter,
    open: vi.fn(async () => ({
      id: serverId,
      name: 'Study group',
      ownerMembershipId: memberId,
      orderVersion: '1',
      categories: [],
      channels: [],
    })),
    membership: {
      current: vi.fn(async () => ({
        serverId,
        membershipId: memberId,
        isOwner: true,
      })),
      leave: vi.fn(),
    },
    deletion: { confirm: vi.fn(), status: vi.fn() },
  } as unknown as ServersAdapter;
  const store = {
    read: vi.fn(async () => []),
    remember: vi.fn(async () => undefined),
    forget: vi.fn(async () => undefined),
  };
  const terminal = vi.fn();
  // StrictMode mounts, tears down and remounts the effect: the first read is
  // cancelled and the second must still be admitted.
  const hook = renderHook(
    () => {
      const deletion = useServerDeletion(serverId, servers, store, terminal);
      const { open } = deletion;
      useEffect(() => {
        void open();
      }, [open]);
      return deletion;
    },
    { wrapper: StrictMode },
  );
  await act(async () => {});
  expect(hook.result.current.phase).toBe('confirming');
});
