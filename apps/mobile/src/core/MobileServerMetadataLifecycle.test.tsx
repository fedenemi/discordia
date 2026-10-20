import { act, useEffect } from 'react';
import { createRoot, type Root } from 'test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import {
  ServerMetadataSessionProvider,
  useServerMetadataSession,
  useServerMetadataScopes,
  setActiveSession,
  clearActiveSession,
} from '@discordia/shared';
import { mockServersAdapter } from '../../../../packages/shared/src/servers/mockServersAdapter';
import {
  session,
  serverId,
} from '../../../../packages/shared/src/notifications/unreadLive.test-support';
import { MobileServerMetadataLifecycle } from './MobileServerMetadataLifecycle';
const native = vi.hoisted(() => ({
  callback: undefined as ((state: string) => void) | undefined,
  remove: vi.fn(),
}));
vi.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: (_name: string, callback: (state: string) => void) => {
      native.callback = callback;
      return { remove: native.remove };
    },
  },
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  clearActiveSession();
  vi.clearAllMocks();
});
it('retires background feeds and restores the same session on foreground return', async () => {
  setActiveSession(session);
  const detail = {
    id: serverId,
    name: 'Group',
    settingsVersion: '7',
    ownerMembershipId: session.identity.userId,
    orderVersion: '1',
    channels: [],
    categories: [],
  };
  const signals: AbortSignal[] = [];
  const open = vi.fn().mockResolvedValue(detail);
  const adapter = {
    ...mockServersAdapter,
    open,
    settingsLive: {
      connect: (_ids: readonly string[], _listener: unknown, signal: AbortSignal) => {
        signals.push(signal);
      },
    },
  };
  function Consumer() {
    useServerMetadataScopes([serverId]);
    const { coordinator } = useServerMetadataSession();
    useEffect(() => {
      coordinator?.observe(detail);
    }, [coordinator]);
    return null;
  }
  await act(async () => {
    root = createRoot();
    root.render(
      <ServerMetadataSessionProvider adapter={adapter}>
        <MobileServerMetadataLifecycle />
        <Consumer />
      </ServerMetadataSessionProvider>,
    );
  });
  expect(signals).toHaveLength(1);
  await act(async () => native.callback!('background'));
  expect(signals[0].aborted).toBe(true);
  await act(async () => native.callback!('active'));
  expect(signals).toHaveLength(2);
  expect(open).toHaveBeenCalledTimes(1);
  await act(async () => root!.unmount());
  root = undefined;
  expect(native.remove).toHaveBeenCalledTimes(1);
});
