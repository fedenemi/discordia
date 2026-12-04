import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import type { AuthenticatedSession } from '../auth/gatewaySessionClient';
import {
  expireActiveSession,
  forgetExpiredSession,
  takeSessionResume,
} from '../auth/sessionExpiry';
import type { ChannelMessagesAdapter } from './channelMessages';
import { useChannelMessages } from './useChannelMessages';

function session(userId: string): AuthenticatedSession {
  return {
    accessToken: `token-${userId}`,
    tokenType: 'Bearer',
    accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
    sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    identity: { userId, sessionId: `session-${userId}`, isStaff: false },
  };
}

const adapter: ChannelMessagesAdapter = {
  loadHistory: async () => ({ messages: [] }),
  connect: async (_context, listener) => {
    listener.onStatus('connected');
    return { send: async () => new Promise(() => {}), close: () => undefined };
  },
};

/** Open one text channel the way both clients do, without reconnection. */
function openChannel(channelId = 'channel-1') {
  return renderHook(() =>
    useChannelMessages('server-1', channelId, adapter, () => 'client-1', {
      reconnectDelaysMs: [],
    }),
  );
}

afterEach(() => {
  cleanup();
  forgetExpiredSession();
  clearActiveSession();
});

it('gives the unsent draft back when the same user returns after an expired session', async () => {
  setActiveSession(session('ana'));
  const before = openChannel();
  await waitFor(() => expect(before.result.current.status).toBe('connected'));
  act(() => before.result.current.setDraft('Mañana llego tarde'));
  act(() => expireActiveSession());
  before.unmount();

  setActiveSession(session('ana'));
  expect(takeSessionResume('ana')).toEqual({
    serverId: 'server-1',
    channelId: 'channel-1',
  });
  const after = openChannel();
  await waitFor(() =>
    expect(after.result.current.draft).toBe('Mañana llego tarde'),
  );
});

it('starts another account with an empty composer in the same channel', async () => {
  setActiveSession(session('ana'));
  const before = openChannel();
  await waitFor(() => expect(before.result.current.status).toBe('connected'));
  act(() => before.result.current.setDraft('Solo para Ana'));
  act(() => expireActiveSession());
  before.unmount();

  setActiveSession(session('bruno'));
  expect(takeSessionResume('bruno')).toBeUndefined();
  const after = openChannel();
  await waitFor(() => expect(after.result.current.status).toBe('connected'));
  expect(after.result.current.draft).toBe('');
});
