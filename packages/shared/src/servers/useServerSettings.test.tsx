import { createElement, StrictMode, type PropsWithChildren } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  deferred,
  session,
  serverId,
} from '../notifications/unreadLive.test-support';
import { mockServersAdapter } from './mockServersAdapter';
import { ServerSettingsError, type ServerSettings } from './settings';
import { useServerSettings } from './useServerSettings';
import {
  ServerMetadataSessionProvider,
  useServerMetadataSession,
} from './serverMetadataSession';

const settings = (version = '7', name = 'Group'): ServerSettings => ({
  serverId,
  name,
  settingsVersion: version,
  iconUrl: 'https://example.test/icon',
});
function harness() {
  const readSettings = vi.fn().mockResolvedValue(settings());
  const updateSettings = vi.fn().mockResolvedValue(settings('8', 'Saved'));
  const open = vi.fn().mockResolvedValue({
    id: serverId,
    name: 'Saved',
    settingsVersion: '8',
    ownerMembershipId: session.identity.userId,
    orderVersion: '1',
    channels: [],
    categories: [],
    canManageServerSettings: true,
  });
  const adapter = {
    ...mockServersAdapter,
    settings: { readSettings, updateSettings },
    open,
  };
  const wrapper = ({ children }: PropsWithChildren) =>
    createElement(ServerMetadataSessionProvider, { adapter }, children);
  const hook = renderHook(
    ({ id = serverId, allowed = true }) => ({
      editor: useServerSettings(id, adapter, allowed),
      metadata: useServerMetadataSession(),
    }),
    { initialProps: { id: serverId, allowed: true }, wrapper },
  );
  return { ...hook, readSettings, updateSettings, open };
}
it('restarts the initial settings read after StrictMode effect cleanup', async () => {
  const readSettings = vi.fn().mockResolvedValue(settings());
  const adapter = {
    ...mockServersAdapter,
    settings: { readSettings, updateSettings: vi.fn() },
  };
  const wrapper = ({ children }: PropsWithChildren) => (
    <StrictMode>{children}</StrictMode>
  );
  const h = renderHook(() => useServerSettings(serverId, adapter, true), {
    wrapper,
  });
  await waitFor(() => expect(h.result.current.baseline?.name).toBe('Group'));
  expect(h.result.current.loading).toBe(false);
});
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});
it('loads a baseline, detects reverted edits and blocks unchanged/invalid/duplicate saves', async () => {
  const h = harness();
  await waitFor(() => expect(h.result.current.editor.baseline).toBeTruthy());
  expect(h.result.current.editor.saveDisabled).toBe(true);
  act(() => h.result.current.editor.setName('Other'));
  expect(h.result.current.editor.dirty).toBe(true);
  act(() => h.result.current.editor.setName(' Group '));
  expect(h.result.current.editor.dirty).toBe(false);
  act(() => h.result.current.editor.setName('a\nb'));
  await act(() => h.result.current.editor.save());
  expect(h.updateSettings).not.toHaveBeenCalled();
  act(() => h.result.current.editor.setName('Saved'));
  const pending = deferred<ServerSettings>();
  h.updateSettings.mockReturnValue(pending.promise);
  act(() => {
    void h.result.current.editor.save();
    void h.result.current.editor.save();
  });
  expect(h.updateSettings).toHaveBeenCalledTimes(1);
  await act(async () => pending.resolve(settings('8', 'Saved')));
  expect(h.result.current.editor.acknowledged?.settingsVersion).toBe('8');
});
it('retains dirty input and original baseline until explicit reload on remote conflict', async () => {
  const h = harness();
  await waitFor(() => expect(h.result.current.editor.baseline).toBeTruthy());
  act(() => h.result.current.editor.setName('My draft'));
  act(() =>
    h.result.current.metadata.coordinator!.observe(settings('8', 'Remote')),
  );
  expect(h.result.current.editor).toMatchObject({
    conflict: true,
    requiresReload: true,
    draft: { name: 'My draft' },
    baseline: { settingsVersion: '7' },
  });
  await act(() => h.result.current.editor.save());
  expect(h.updateSettings).not.toHaveBeenCalled();
  h.readSettings.mockResolvedValue(settings('8', 'Remote'));
  await act(() => h.result.current.editor.reload());
  expect(h.result.current.editor).toMatchObject({
    conflict: false,
    dirty: false,
    baseline: { settingsVersion: '8' },
  });
});
it('adopts newer observations in a clean editor', async () => {
  const h = harness();
  await waitFor(() => expect(h.result.current.editor.baseline).toBeTruthy());
  act(() =>
    h.result.current.metadata.coordinator!.observe(settings('8', 'Remote')),
  );
  expect(h.result.current.editor.draft.name).toBe('Remote');
});
it('keeps acknowledged save success separate from a failed detail refresh', async () => {
  const h = harness();
  await waitFor(() => expect(h.result.current.editor.baseline).toBeTruthy());
  h.open.mockRejectedValue(new Error('read failed'));
  act(() => h.result.current.editor.setName('Saved'));
  await act(() => h.result.current.editor.save());
  expect(h.result.current.editor.acknowledged?.name).toBe('Saved');
  expect(h.result.current.metadata.observations[serverId]).toMatchObject({
    stale: true,
    data: { name: 'Saved' },
  });
  expect(h.updateSettings).toHaveBeenCalledTimes(1);
});
it.each(['uncertain', 'conflict'] as const)(
  'requires read recovery and explicit reload after %s, without resubmitting',
  async (code) => {
    const h = harness();
    await waitFor(() => expect(h.result.current.editor.baseline).toBeTruthy());
    h.updateSettings.mockRejectedValue(new ServerSettingsError(code));
    act(() => h.result.current.editor.setName('Mine'));
    await act(() => h.result.current.editor.save());
    expect(h.result.current.editor.requiresReload).toBe(true);
    h.readSettings.mockResolvedValue(settings('8', 'Observed'));
    await act(() => h.result.current.editor.reconcile());
    expect(h.result.current.editor.draft.name).toBe('Mine');
    expect(h.result.current.editor.saveDisabled).toBe(true);
    await act(() => h.result.current.editor.save());
    expect(h.updateSettings).toHaveBeenCalledTimes(1);
    await act(() => h.result.current.editor.reload());
    expect(h.result.current.editor.draft.name).toBe('Observed');
  },
);
it('distinguishes rejected imagery, discard, removal and picker cancellation', async () => {
  const h = harness();
  await waitFor(() => expect(h.result.current.editor.baseline).toBeTruthy());
  act(() => h.result.current.editor.rejectImage('banner', 'Invalid source'));
  expect(h.result.current.editor.saveDisabled).toBe(true);
  act(() => h.result.current.editor.discardImage('banner'));
  expect(h.result.current.editor.draft.banner.action).toBe('keep');
  act(() => h.result.current.editor.setImage('icon'));
  expect(h.result.current.editor.draft.icon.action).toBe('remove');
  await act(() => h.result.current.editor.save());
  expect(h.updateSettings.mock.calls[0][1].icon).toEqual({ action: 'remove' });
});
it('preserves in-flight save identity across token renewal and ignores replaced-session results', async () => {
  const h = harness();
  await waitFor(() => expect(h.result.current.editor.baseline).toBeTruthy());
  const pending = deferred<ServerSettings>();
  h.updateSettings.mockReturnValue(pending.promise);
  act(() => h.result.current.editor.setName('Mine'));
  act(() => {
    void h.result.current.editor.save();
    setActiveSession({ ...session, accessToken: 'renewed' });
  });
  expect(h.result.current.editor.pending).toBe(true);
  await act(async () => pending.resolve(settings('8', 'Mine')));
  expect(h.result.current.editor.acknowledged?.name).toBe('Mine');
  const late = deferred<ServerSettings>();
  h.updateSettings.mockReturnValue(late.promise);
  act(() => h.result.current.editor.setName('Old'));
  act(() => {
    void h.result.current.editor.save();
    setActiveSession({
      ...session,
      identity: { ...session.identity, sessionId: 'replacement' },
    });
  });
  await act(async () => late.resolve(settings('9', 'Old')));
  expect(h.result.current.editor.baseline?.name).not.toBe('Old');
  expect(h.result.current.editor.acknowledged).toBeUndefined();
});
it('withdraws protected draft state on denial and does not read with missing capability', async () => {
  const h = harness();
  await waitFor(() => expect(h.result.current.editor.baseline).toBeTruthy());
  h.updateSettings.mockRejectedValue(new ServerSettingsError('denied'));
  act(() => h.result.current.editor.setName('Mine'));
  await act(() => h.result.current.editor.save());
  expect(h.result.current.editor.baseline).toBeUndefined();
  expect(h.result.current.editor.canManage).toBe(false);
  h.rerender({ id: 'different', allowed: false });
  expect(h.readSettings).toHaveBeenCalledTimes(1);
});
it('retires save callbacks after a server change', async () => {
  const h = harness();
  await waitFor(() => expect(h.result.current.editor.baseline).toBeTruthy());
  const pending = deferred<ServerSettings>();
  h.updateSettings.mockReturnValue(pending.promise);
  act(() => h.result.current.editor.setName('Old'));
  act(() => {
    void h.result.current.editor.save();
  });
  h.rerender({ id: 'different', allowed: false });
  await act(async () => pending.resolve(settings('8', 'Old')));
  expect(h.result.current.editor.acknowledged).toBeUndefined();
});
