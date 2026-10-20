import { createElement, type PropsWithChildren } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  deferred,
  session,
  serverId,
} from '../notifications/unreadLive.test-support';
import { mockServersAdapter } from './mockServersAdapter';
import { ServerMetadataCoordinator } from './serverMetadataCoordinator';
import {
  ServerMetadataSessionProvider,
  useServerMetadataSession,
  mergeServerMetadata,
} from './serverMetadataSession';
import { useServerSettings } from './useServerSettings';
import { useServerDetail } from './hooks';
import type { ServerDetail } from './servers';
import type { SettingsLiveListener } from './settingsLive';

const owners: ServerMetadataCoordinator[] = [];
const detail = (version = '7', name = 'Group'): ServerDetail => ({
  id: serverId,
  name,
  settingsVersion: version,
  ownerMembershipId: session.identity.userId,
  orderVersion: '1',
  channels: [],
  categories: [],
  canManageServerSettings: true,
});
function setup() {
  const feeds: { listener: SettingsLiveListener; signal: AbortSignal }[] = [];
  const open = vi.fn(
    (_id: string, signal?: AbortSignal): Promise<ServerDetail> =>
      new Promise((_resolve, reject) =>
        signal?.addEventListener('abort', () => reject(new Error('cancelled'))),
      ),
  );
  const readSettings = vi
    .fn()
    .mockResolvedValue({ serverId, name: 'Group', settingsVersion: '7' });
  const adapter = {
    ...mockServersAdapter,
    open,
    settings: { readSettings, updateSettings: vi.fn() },
    settingsLive: {
      connect: (
        _ids: readonly string[],
        listener: SettingsLiveListener,
        signal: AbortSignal,
      ) => {
        feeds.push({ listener, signal });
      },
    },
  };
  return { adapter, open, feeds };
}
function editor() {
  const h = setup();
  const wrapper = ({ children }: PropsWithChildren) =>
    createElement(
      ServerMetadataSessionProvider,
      { adapter: h.adapter },
      children,
    );
  return {
    ...h,
    ...renderHook(
      () => ({
        form: useServerSettings(serverId, h.adapter, true),
        metadata: useServerMetadataSession(),
      }),
      { wrapper },
    ),
  };
}
async function flush() {
  for (let turn = 0; turn < 8; turn++) await Promise.resolve();
}
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  owners.splice(0).forEach((owner) => owner.dispose());
  clearActiveSession();
});

it('merges the captured immutable metadata input instead of rereading mutable state', () => {
  const h = setup();
  const owner = new ServerMetadataCoordinator(h.adapter);
  owners.push(owner);
  owner.mount();
  const navigation = detail();
  owner.observe(navigation);
  const first = owner.getSnapshot()[serverId];
  owner.observe(detail('8', 'New heading'));
  const second = owner.getSnapshot()[serverId];
  expect(second).not.toBe(first);
  expect(mergeServerMetadata(navigation, first).name).toBe('Group');
  expect(mergeServerMetadata(navigation, second)).toMatchObject({
    name: 'New heading',
    settingsVersion: '8',
    channels: navigation.channels,
    ownerMembershipId: navigation.ownerMembershipId,
  });
});

it('updates selected detail metadata independently of the navigation snapshot', async () => {
  const h = setup();
  const navigation = detail();
  h.open.mockResolvedValue(navigation);
  const wrapper = ({ children }: PropsWithChildren) =>
    createElement(
      ServerMetadataSessionProvider,
      { adapter: h.adapter },
      children,
    );
  const selected = renderHook(
    () => ({
      view: useServerDetail(serverId, h.adapter),
      metadata: useServerMetadataSession(),
    }),
    { wrapper },
  );
  await waitFor(() => expect(selected.result.current.view.data).toBeTruthy());
  act(() =>
    selected.result.current.metadata.coordinator!.observe(
      detail('8', 'New heading'),
    ),
  );
  expect(selected.result.current.view.data?.name).toBe('New heading');
  expect(selected.result.current.view.data?.channels).toBe(navigation.channels);
  expect(h.open).toHaveBeenCalledTimes(1);
});

it.each([true, false])(
  'reconciles a re-retained scope when its cancelled read settled: %s',
  async (settled) => {
    const h = setup();
    const owner = new ServerMetadataCoordinator(h.adapter);
    owners.push(owner);
    owner.mount();
    owner.observe(detail());
    const release = owner.retain([serverId]);
    h.feeds.at(-1)!.listener.invalidated(serverId, '8');
    expect(h.open).toHaveBeenCalledTimes(1);
    release();
    if (settled) await flush();
    owner.retain([serverId]);
    h.feeds.at(-1)!.listener.ready(serverId, '8');
    await flush();
    expect(h.open).toHaveBeenCalledTimes(2);
    expect(owner.getSnapshot()[serverId].requiredVersion).toBe('8');
  },
);

it('keeps a rejected image candidate blocking saves until explicit replacement/discard', async () => {
  const h = editor();
  await waitFor(() => expect(h.result.current.form.baseline).toBeTruthy());
  act(() => h.result.current.form.rejectImage('banner', 'Invalid candidate'));
  expect(h.result.current.form.errors.banner).toBe('Invalid candidate');
  expect(h.result.current.form.dirty).toBe(true);
  act(() =>
    h.result.current.metadata.coordinator!.observe({
      serverId,
      name: 'Remote',
      settingsVersion: '8',
    }),
  );
  expect(h.result.current.form.errors.banner).toBe('Invalid candidate');
  expect(h.result.current.form.baseline?.settingsVersion).toBe('7');
  expect(h.result.current.form.requiresReload).toBe(true);
  expect(h.result.current.form.saveDisabled).toBe(true);
});

it('blocks a dirty draft once the settings feed reports a newer revision', async () => {
  const h = editor();
  await waitFor(() => expect(h.result.current.form.baseline).toBeTruthy());
  act(() => h.result.current.form.setName('My draft'));
  expect(h.result.current.form.saveDisabled).toBe(false);
  act(() => h.feeds.at(-1)!.listener.invalidated(serverId, '8'));
  expect(h.result.current.form.requiresReload).toBe(true);
  expect(h.result.current.form.saveDisabled).toBe(true);
  expect(h.result.current.form.draft.name).toBe('My draft');
  expect(h.result.current.form.baseline?.settingsVersion).toBe('7');
  await act(() => h.result.current.form.save());
  expect(h.adapter.settings.updateSettings).not.toHaveBeenCalled();
});

it('does not replace an absent capability/revision from a legacy response with cached authority', () => {
  const h = setup();
  const owner = new ServerMetadataCoordinator(h.adapter);
  owners.push(owner);
  owner.mount();
  owner.observe(detail());
  owner.retain([serverId]);
  const legacy: ServerDetail = {
    ...detail(),
    settingsVersion: undefined,
    canManageServerSettings: false,
  };
  owner.observe(legacy);
  expect(
    mergeServerMetadata(legacy, owner.getSnapshot()[serverId])
      .canManageServerSettings,
  ).toBe(false);
  expect(
    mergeServerMetadata(legacy, owner.getSnapshot()[serverId]).settingsVersion,
  ).toBeUndefined();
  expect(owner.getSnapshot()[serverId]).toMatchObject({
    data: undefined,
    canManage: false,
    unavailable: false,
  });
  expect(h.feeds.at(-1)!.signal.aborted).toBe(true);
  owner.observe(detail('8'));
  expect(h.feeds.at(-1)!.signal.aborted).toBe(false);
  expect(owner.getSnapshot()[serverId].data?.settingsVersion).toBe('8');
});

it('coalesces repeated readiness and invalidations while preserving the highest revision', async () => {
  const h = setup();
  const pending = deferred<ServerDetail>();
  h.open
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(detail('9007199254740993'));
  const owner = new ServerMetadataCoordinator(h.adapter);
  owners.push(owner);
  owner.mount();
  owner.observe(detail());
  owner.retain([serverId]);
  const feed = h.feeds.at(-1)!.listener;
  feed.invalidated(serverId, '9007199254740993');
  feed.ready(serverId, '8');
  feed.ready(serverId, '9007199254740993');
  feed.invalidated(serverId, '9007199254740993');
  expect(owner.getSnapshot()[serverId].requiredVersion).toBe(
    '9007199254740993',
  );
  pending.resolve(detail('9007199254740993'));
  await flush();
  expect(h.open).toHaveBeenCalledTimes(1);
  expect(owner.getSnapshot()[serverId].stale).toBe(false);
});

it('allows a clean editor to adopt the completed refresh', async () => {
  const h = editor();
  const pending = deferred<ServerDetail>();
  h.open.mockReturnValueOnce(pending.promise);
  await waitFor(() => expect(h.result.current.form.baseline).toBeTruthy());
  act(() => h.feeds.at(-1)!.listener.invalidated(serverId, '8'));
  expect(h.result.current.form.baseline?.settingsVersion).toBe('7');
  expect(h.result.current.form.requiresReload).toBe(false);
  await act(async () => {
    pending.resolve(detail('8', 'Remote'));
    await flush();
  });
  expect(h.result.current.form.baseline?.settingsVersion).toBe('8');
  expect(h.result.current.form.draft.name).toBe('Remote');
  expect(h.result.current.form.requiresReload).toBe(false);
});

it('blocks edits started while the newer revision is still being read', async () => {
  const h = editor();
  await waitFor(() => expect(h.result.current.form.baseline).toBeTruthy());
  act(() => h.feeds.at(-1)!.listener.invalidated(serverId, '8'));
  act(() => h.result.current.form.setName('Started during refresh'));
  expect(h.result.current.form.saveDisabled).toBe(true);
  await act(() => h.result.current.form.save());
  expect(h.adapter.settings.updateSettings).not.toHaveBeenCalled();
});

it('requires an explicit reload that covers the live revision before rebasing a dirty draft', async () => {
  const h = editor();
  await waitFor(() => expect(h.result.current.form.baseline).toBeTruthy());
  act(() => h.result.current.form.setName('My draft'));
  act(() => h.feeds.at(-1)!.listener.invalidated(serverId, '8'));
  await act(() => h.result.current.form.reload());
  expect(h.result.current.form.requiresReload).toBe(true);
  expect(h.result.current.form.draft.name).toBe('My draft');
  h.adapter.settings.readSettings.mockResolvedValueOnce({
    serverId,
    name: 'Remote',
    settingsVersion: '8',
  });
  await act(() => h.result.current.form.reload());
  expect(h.result.current.form.requiresReload).toBe(false);
  expect(h.result.current.form.baseline?.settingsVersion).toBe('8');
  expect(h.result.current.form.draft.name).toBe('Remote');
});

it('keeps rejected candidates until explicit discard when no remote conflict exists', async () => {
  const h = editor();
  await waitFor(() => expect(h.result.current.form.baseline).toBeTruthy());
  act(() => h.result.current.form.rejectImage('icon', 'Invalid candidate'));
  act(() => h.result.current.metadata.coordinator!.observe(detail()));
  expect(h.result.current.form.errors.icon).toBe('Invalid candidate');
  act(() => h.result.current.form.discardImage('icon'));
  expect(h.result.current.form.errors.icon).toBeUndefined();
  expect(h.result.current.form.dirty).toBe(false);
});

it('retires a pending refresh and editor authority on a legacy projection', async () => {
  const h = editor();
  const pending = deferred<ServerDetail>();
  h.open.mockReturnValueOnce(pending.promise);
  await waitFor(() => expect(h.result.current.form.baseline).toBeTruthy());
  act(() => h.feeds.at(-1)!.listener.invalidated(serverId, '8'));
  const signal = h.open.mock.calls[0][1]!;
  const legacy = {
    ...detail(),
    name: 'Legacy',
    settingsVersion: undefined,
    canManageServerSettings: false,
  };
  act(() => h.result.current.metadata.coordinator!.observe(legacy));
  expect(signal.aborted).toBe(true);
  expect(h.result.current.form.canManage).toBe(false);
  expect(h.result.current.form.baseline).toBeUndefined();
  await act(async () => {
    pending.resolve(detail('8'));
    await flush();
  });
  expect(
    mergeServerMetadata(
      legacy,
      h.result.current.metadata.observations[serverId],
    ).name,
  ).toBe('Legacy');
  expect(h.result.current.metadata.observations[serverId].data).toBeUndefined();
});

it('treats a legacy detail refresh as unsupported without follow-up reads', async () => {
  const h = setup();
  h.open.mockResolvedValueOnce({
    ...detail(),
    settingsVersion: undefined,
    canManageServerSettings: false,
  });
  const owner = new ServerMetadataCoordinator(h.adapter);
  owners.push(owner);
  owner.mount();
  owner.observe(detail());
  owner.retain([serverId]);
  h.feeds.at(-1)!.listener.invalidated(serverId, '8');
  await flush();
  expect(h.open).toHaveBeenCalledTimes(1);
  expect(owner.getSnapshot()[serverId]).toMatchObject({
    data: undefined,
    canManage: false,
    unavailable: false,
  });
  expect(h.feeds.at(-1)!.signal.aborted).toBe(true);
});
