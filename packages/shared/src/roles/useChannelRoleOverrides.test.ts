import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import { RoleError } from './roles';
import { useChannelRoleOverrides } from './useChannelRoleOverrides';
import type { ChannelRoleOverrides } from './channelRoleOverrides';
import {
  scope,
  snapshot,
  overrideAdapter,
  otherChannelId,
} from './channelRoleOverrides.testFixtures';
import { deferred, otherServerId, secondRoleId, session } from './testFixtures';

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});
const fresh: ChannelRoleOverrides = {
  ...snapshot,
  version: '2',
  accessVersion: '11',
  allow: ['add_reactions', 'view_channels'],
  deny: [],
};
function setup(
  onSaved?: (value: ChannelRoleOverrides) => void | Promise<void>,
) {
  const adapter = overrideAdapter();
  const hook = renderHook(
    (target: typeof scope) =>
      useChannelRoleOverrides({ ...target, adapter, onSaved }),
    { initialProps: scope },
  );
  return { adapter, ...hook };
}
async function loaded(result: ReturnType<typeof setup>['result']) {
  await waitFor(() => expect(result.current.baseline).toEqual(snapshot));
}
function edit(result: ReturnType<typeof setup>['result']) {
  act(() => result.current.setPermission('send_messages', 'allow'));
}

describe('one shared channel override editor', () => {
  it('loads the exact pair and distinguishes inherit from an explicit denial', async () => {
    const { result, adapter } = setup();
    expect(result.current.loading).toBe(true);
    await loaded(result);
    expect(adapter.read).toHaveBeenCalledExactlyOnceWith(
      scope,
      expect.any(AbortSignal),
    );
    expect(result.current.choices).toMatchObject({
      view_channels: 'allow',
      send_messages: 'deny',
      speak: 'inherit',
    });
    expect(result.current.dirty).toBe(false);
    expect(result.current.canSave).toBe(false);
    await act(() => result.current.save());
    expect(adapter.replace).not.toHaveBeenCalled();
  });
  it('keeps changes local and discards only the unsaved draft', async () => {
    const { result, adapter } = setup();
    await loaded(result);
    edit(result);
    expect(result.current.dirty).toBe(true);
    expect(result.current.canSave).toBe(true);
    expect(adapter.replace).not.toHaveBeenCalled();
    act(() => result.current.discardChanges());
    expect(result.current.choices.send_messages).toBe('deny');
    expect(result.current.dirty).toBe(false);
  });
  it('sends a complete replacement once and publishes the acknowledgement before refreshing navigation', async () => {
    const callback = deferred<void>();
    const onSaved = vi.fn(() => callback.promise);
    const { result, adapter } = setup(onSaved);
    await loaded(result);
    edit(result);
    let saving!: Promise<void>;
    act(() => {
      saving = result.current.save();
      void result.current.save();
    });
    await waitFor(() => expect(result.current.saved?.version).toBe('2'));
    expect(adapter.replace).toHaveBeenCalledExactlyOnceWith(
      scope,
      {
        version: '1',
        allow: ['send_messages', 'view_channels'],
        deny: [],
      },
      expect.any(AbortSignal),
    );
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(result.current.saving).toBe(true);
    await act(async () => {
      callback.resolve();
      await saving;
    });
    expect(result.current.saving).toBe(false);
    expect(result.current.dirty).toBe(false);
  });
  it('keeps acknowledged success separate from failed follow-up work', async () => {
    const { result, adapter } = setup(async () => {
      throw new Error('private callback data');
    });
    await loaded(result);
    edit(result);
    await act(() => result.current.save());
    expect(result.current.saved?.version).toBe('2');
    expect(result.current.error).toBeUndefined();
    expect(result.current.refreshError?.code).toBe('network_error');
    expect(adapter.replace).toHaveBeenCalledTimes(1);
  });
  it('resets all rules to inheritance through the same versioned save', async () => {
    const { result, adapter } = setup();
    await loaded(result);
    act(() => result.current.inheritAll());
    expect(new Set(Object.values(result.current.choices))).toEqual(
      new Set(['inherit']),
    );
    await act(() => result.current.save());
    expect(adapter.replace).toHaveBeenCalledWith(
      scope,
      { version: '1', allow: [], deny: [] },
      expect.any(AbortSignal),
    );
  });
  it.each(['version_conflict', 'conflict', 'update_uncertain'] as const)(
    'requires a fresh read and explicit review after %s; discard cannot bypass it',
    async (code) => {
      const { result, adapter } = setup();
      await loaded(result);
      edit(result);
      vi.mocked(adapter.replace).mockRejectedValueOnce(new RoleError(code));
      await act(() => result.current.save());
      expect(result.current.choices.send_messages).toBe('allow');
      expect(result.current.requiresReload).toBe(true);
      act(() => result.current.discardChanges());
      expect(result.current.requiresReload).toBe(true);
      edit(result);
      act(() => result.current.useReloaded());
      await act(() => result.current.save());
      expect(adapter.replace).toHaveBeenCalledTimes(1);
      vi.mocked(adapter.read).mockResolvedValueOnce(fresh);
      await act(() => result.current.reload());
      expect(result.current.reloaded).toEqual(fresh);
      expect(result.current.choices.send_messages).toBe('allow');
      expect(result.current.canSave).toBe(false);
      act(() => result.current.useReloaded());
      expect(result.current.choices.send_messages).toBe('inherit');
      expect(result.current.requiresReload).toBe(false);
      expect(result.current.dirty).toBe(false);
      edit(result);
      await act(() => result.current.save());
      expect(vi.mocked(adapter.replace).mock.calls[1][1].version).toBe('2');
    },
  );
  it('does not turn an unchanged recovery read into automatic replay', async () => {
    const { result, adapter } = setup();
    await loaded(result);
    edit(result);
    vi.mocked(adapter.replace).mockRejectedValue(
      new RoleError('update_uncertain'),
    );
    await act(() => result.current.save());
    await act(() => result.current.reload());
    expect(result.current.requiresReload).toBe(true);
    expect(result.current.reloaded?.version).toBe('1');
    expect(adapter.replace).toHaveBeenCalledTimes(1);
  });
  it('keeps the recovery fence and draft when the recovery read fails', async () => {
    const { result, adapter } = setup();
    await loaded(result);
    edit(result);
    vi.mocked(adapter.replace).mockRejectedValue(
      new RoleError('update_uncertain'),
    );
    await act(() => result.current.save());
    vi.mocked(adapter.read).mockRejectedValueOnce(
      new Error('private read error'),
    );
    await act(() => result.current.reload());
    expect(result.current.error?.code).toBe('network_error');
    expect(result.current.requiresReload).toBe(true);
    expect(result.current.choices.send_messages).toBe('allow');
    expect(result.current.reloaded).toBeUndefined();
  });
  it('requires review for a dirty draft when another role advances the channel revision', async () => {
    const { result, adapter } = setup();
    await loaded(result);
    edit(result);
    vi.mocked(adapter.read).mockResolvedValueOnce({
      ...snapshot,
      version: '9',
    });
    await act(() => result.current.reload());
    expect(result.current.baseline?.version).toBe('1');
    expect(result.current.reloaded?.version).toBe('9');
    expect(result.current.choices.send_messages).toBe('allow');
    expect(result.current.requiresReload).toBe(true);
  });
  it('never regresses below a previously observed recovery revision', async () => {
    const { result, adapter } = setup();
    await loaded(result);
    edit(result);
    vi.mocked(adapter.read)
      .mockResolvedValueOnce(fresh)
      .mockResolvedValueOnce(snapshot);
    await act(() => result.current.reload());
    await act(() => result.current.reload());
    expect(result.current.error?.code).toBe('unexpected_response');
    expect(result.current.reloaded).toBeUndefined();
    expect(result.current.requiresReload).toBe(true);
  });
  it('updates a clean baseline on reload without manufacturing edits', async () => {
    const { result, adapter } = setup();
    await loaded(result);
    vi.mocked(adapter.read).mockResolvedValueOnce(fresh);
    await act(() => result.current.reload());
    expect(result.current.baseline).toEqual(fresh);
    expect(result.current.choices.add_reactions).toBe('allow');
    expect(result.current.requiresReload).toBe(false);
    expect(result.current.dirty).toBe(false);
  });
  it.each(['session_expired', 'forbidden', 'unavailable'] as const)(
    'withdraws protected state on %s without ending the login',
    async (code) => {
      const { result, adapter } = setup();
      await loaded(result);
      edit(result);
      vi.mocked(adapter.replace).mockRejectedValueOnce(new RoleError(code));
      await act(() => result.current.save());
      expect(result.current.baseline).toBeUndefined();
      expect(result.current.accessDenied).toBe(true);
      expect(result.current.canSave).toBe(false);
      await act(() => result.current.save());
      expect(adapter.replace).toHaveBeenCalledTimes(1);
      expect(result.current.saved).toBeUndefined();
    },
  );
  it('retains a correctable draft after definitive validation rejection', async () => {
    const { result, adapter } = setup();
    await loaded(result);
    edit(result);
    vi.mocked(adapter.replace).mockRejectedValueOnce(
      new RoleError('invalid_input'),
    );
    await act(() => result.current.save());
    expect(result.current.canSave).toBe(true);
    expect(result.current.requiresReload).toBe(false);
    expect(result.current.choices.send_messages).toBe('allow');
  });
  it('treats unclassified adapter failures and mismatched acknowledgements as uncertain', async () => {
    const { result, adapter } = setup();
    await loaded(result);
    edit(result);
    vi.mocked(adapter.replace).mockResolvedValueOnce({
      ...fresh,
      roleId: secondRoleId,
    });
    await act(() => result.current.save());
    expect(result.current.error?.code).toBe('update_uncertain');
    expect(result.current.requiresReload).toBe(true);
  });
  it('does not run overlapping reads or save using a read started before recovery', async () => {
    const { result, adapter } = setup();
    await loaded(result);
    edit(result);
    const reading = deferred<ChannelRoleOverrides>();
    vi.mocked(adapter.read).mockReturnValueOnce(reading.promise);
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.reload();
      void result.current.reload();
      void result.current.save();
    });
    expect(adapter.read).toHaveBeenCalledTimes(2);
    expect(adapter.replace).not.toHaveBeenCalled();
    await act(async () => {
      reading.resolve(fresh);
      await pending;
    });
    expect(result.current.requiresReload).toBe(true);
  });
  it.each(['channelId', 'roleId', 'serverId'] as const)(
    'retires work and ignores late responses when %s changes',
    async (key) => {
      const { result, adapter, rerender } = setup();
      await loaded(result);
      edit(result);
      const pending = deferred<ChannelRoleOverrides>();
      vi.mocked(adapter.replace).mockReturnValueOnce(pending.promise);
      let saving!: Promise<void>;
      act(() => {
        saving = result.current.save();
      });
      const next = {
        ...scope,
        [key]: key === 'channelId' ? otherChannelId : otherServerId,
      };
      vi.mocked(adapter.read).mockResolvedValueOnce({ ...snapshot, ...next });
      rerender(next);
      expect(vi.mocked(adapter.replace).mock.calls[0][2].aborted).toBe(true);
      await waitFor(() => expect(result.current.baseline).toMatchObject(next));
      await act(async () => {
        pending.resolve(fresh);
        await saving;
      });
      expect(result.current.saved).toBeUndefined();
      expect(result.current.dirty).toBe(false);
      expect(result.current.baseline).toMatchObject(next);
    },
  );
  it('retires a replaced adapter and does not publish its late read', async () => {
    const old = overrideAdapter();
    const next = overrideAdapter();
    const pending = deferred<ChannelRoleOverrides>();
    vi.mocked(old.read).mockReturnValueOnce(pending.promise);
    vi.mocked(next.read).mockResolvedValueOnce(fresh);
    const { result, rerender } = renderHook(
      ({ adapter }) => useChannelRoleOverrides({ ...scope, adapter }),
      { initialProps: { adapter: old } },
    );
    rerender({ adapter: next });
    expect(vi.mocked(old.read).mock.calls[0][1].aborted).toBe(true);
    await waitFor(() => expect(result.current.baseline).toEqual(fresh));
    await act(async () => {
      pending.resolve(snapshot);
    });
    expect(result.current.baseline).toEqual(fresh);
  });
  it('preserves draft and in-flight work during token renewal', async () => {
    const { result, adapter } = setup();
    await loaded(result);
    edit(result);
    const pending = deferred<ChannelRoleOverrides>();
    vi.mocked(adapter.replace).mockReturnValueOnce(pending.promise);
    let saving!: Promise<void>;
    act(() => {
      saving = result.current.save();
    });
    act(() =>
      setActiveSession({ ...session, accessToken: 'renewed-test-access' }),
    );
    expect(result.current.choices.send_messages).toBe('allow');
    expect(vi.mocked(adapter.replace).mock.calls[0][2].aborted).toBe(false);
    await act(async () => {
      pending.resolve({ ...fresh, allow: ['send_messages', 'view_channels'] });
      await saving;
    });
    expect(result.current.saved?.version).toBe('2');
    expect(adapter.read).toHaveBeenCalledTimes(1);
  });
  it.each(['logout', 'new-login'] as const)(
    'clears old state and ignores late save on %s',
    async (kind) => {
      const onSaved = vi.fn();
      const { result, adapter } = setup(onSaved);
      await loaded(result);
      edit(result);
      const pending = deferred<ChannelRoleOverrides>();
      vi.mocked(adapter.replace).mockReturnValueOnce(pending.promise);
      let saving!: Promise<void>;
      act(() => {
        saving = result.current.save();
      });
      act(() =>
        kind === 'logout'
          ? clearActiveSession()
          : setActiveSession({
              ...session,
              identity: { ...session.identity, sessionId: secondRoleId },
            }),
      );
      expect(result.current.saved).toBeUndefined();
      expect(result.current.dirty).toBe(false);
      expect(vi.mocked(adapter.replace).mock.calls[0][2].aborted).toBe(true);
      await act(async () => {
        pending.resolve(fresh);
        await saving;
      });
      expect(onSaved).not.toHaveBeenCalled();
      expect(result.current.saved).toBeUndefined();
    },
  );
  it('aborts pending reads on unmount and never invokes a retired callback', async () => {
    const adapter = overrideAdapter();
    const reading = deferred<ChannelRoleOverrides>();
    vi.mocked(adapter.read).mockReturnValueOnce(reading.promise);
    const { unmount } = renderHook(() =>
      useChannelRoleOverrides({ ...scope, adapter }),
    );
    const signal = vi.mocked(adapter.read).mock.calls[0][1];
    unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => {
      reading.resolve(snapshot);
    });
  });
  it('waits for selection without making requests', () => {
    const adapter = overrideAdapter();
    const { result } = renderHook(() =>
      useChannelRoleOverrides({ ...scope, channelId: null, adapter }),
    );
    expect(adapter.read).not.toHaveBeenCalled();
    expect(result.current.canSave).toBe(false);
  });
});
