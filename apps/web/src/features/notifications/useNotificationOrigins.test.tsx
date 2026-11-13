import { cleanup, renderHook, waitFor, act } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setActiveSession, clearActiveSession } from '@discordia/shared';
import {
  session,
  deferred,
} from '../../../../../packages/shared/src/notifications/unreadLive.test-support';
import { useNotificationOrigins } from './useNotificationOrigins';
const mocks = vi.hoisted(() => ({ open: vi.fn(), names: vi.fn() }));
vi.mock('../../core/config', () => ({
  loadWebConfig: () => ({ apiBaseUrl: 'https://gateway.test' }),
}));
vi.mock('../../core/webServersAdapter', () => ({
  createWebServersAdapter: () => ({ open: mocks.open }),
}));
vi.mock('@discordia/shared', async (original) => ({
  ...(await original<typeof import('@discordia/shared')>()),
  createGatewayProfileNamesReader: () => mocks.names,
}));
const mention = {
  kind: 'mention' as const,
  id: 'one',
  serverId: 'server',
  channelId: 'channel',
  sequence: '1',
  createdAt: '2026-11-13T12:00:00Z',
};
const direct = {
  kind: 'direct' as const,
  id: 'two',
  conversationId: 'dm',
  authorId: 'peer',
  sequence: '2',
  createdAt: '2026-11-13T12:01:00Z',
};
beforeEach(() => {
  setActiveSession(session);
  mocks.open.mockResolvedValue({
    name: 'Comunidad',
    channels: [{ id: 'channel', name: 'general' }],
  });
  mocks.names.mockResolvedValue(new Map([['peer', 'Ana']]));
});
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.clearAllMocks();
});
it('labels each source and reads a shared server once for repeated mentions', async () => {
  const hook = renderHook(() =>
    useNotificationOrigins([mention, { ...mention, id: 'three' }, direct]),
  );
  await waitFor(() =>
    expect(hook.result.current.get('mention:one')).toBe('Comunidad · #general'),
  );
  expect(hook.result.current.get('direct:two')).toBe('Ana');
  expect(mocks.open).toHaveBeenCalledOnce();
});
it('uses honest unavailable labels when protected source reads fail', async () => {
  mocks.open.mockRejectedValue(new Error('denied'));
  mocks.names.mockRejectedValue(new Error('unavailable'));
  const hook = renderHook(() => useNotificationOrigins([mention, direct]));
  await waitFor(() =>
    expect(hook.result.current.get('mention:one')).toBe(
      'Servidor o canal no disponible',
    ),
  );
  expect(hook.result.current.get('direct:two')).toBe('Usuario no disponible');
});
it('discards a pending origin after logout', async () => {
  const pending = deferred<Map<string, string>>();
  mocks.names.mockReturnValue(pending.promise);
  const hook = renderHook(() => useNotificationOrigins([direct]));
  act(() => clearActiveSession());
  await act(async () => pending.resolve(new Map([['peer', 'Ana']])));
  expect(hook.result.current.size).toBe(0);
});
