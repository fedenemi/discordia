import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '@discordia/shared';
import {
  createWebUnreadLiveAdapter,
  bindWebUnreadLifecycle,
} from './webUnreadLiveAdapter';
import {
  TestSocket,
  serverId,
  session,
} from '../../../../packages/shared/src/notifications/unreadLive.test-support';

beforeEach(() => {
  TestSocket.instances = [];
  vi.stubGlobal('WebSocket', TestSocket);
  setActiveSession(session);
});
afterEach(() => {
  clearActiveSession();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Web unread live credentials and lifecycle (T4 / AC5)', () => {
  it('uses the current access token in browser subprotocols, never the URL', () => {
    const adapter = createWebUnreadLiveAdapter('https://gateway.test/api/v1');
    const listener = {
      onControl: vi.fn(),
      onError: vi.fn(),
      onStatus: vi.fn(),
    };
    const controller = new AbortController();
    const old = adapter.connect(listener, controller.signal);
    old.setScopes([serverId], '0');
    expect(TestSocket.instances[0].url).toBe('wss://gateway.test/ws');
    expect(TestSocket.instances[0].protocols).toEqual([
      'discordia.auth.v1',
      `discordia.jwt.${session.accessToken}`,
    ]);
    expect(TestSocket.instances[0].url).not.toContain(session.accessToken);
    setActiveSession({ ...session, accessToken: 'dis-271-renewed-web-token' });
    const replacement = adapter.connect(listener, controller.signal);
    expect(TestSocket.instances[1].protocols).toEqual([
      'discordia.auth.v1',
      'discordia.jwt.dis-271-renewed-web-token',
    ]);
    controller.abort();
    expect(
      TestSocket.instances.every(
        (socket) => socket.close.mock.calls.length > 0,
      ),
    ).toBe(true);
    replacement.close();
  });

  it('bridges visible/focus actions to recovery and removes listeners on cleanup', () => {
    const owner = { focus: vi.fn() };
    const stop = bindWebUnreadLifecycle(owner);
    let visible = false;
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() =>
      visible ? 'visible' : 'hidden',
    );
    document.dispatchEvent(new Event('visibilitychange'));
    expect(owner.focus).not.toHaveBeenCalled();
    visible = true;
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
    expect(owner.focus).toHaveBeenCalledTimes(2);
    stop();
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
    expect(owner.focus).toHaveBeenCalledTimes(2);
  });
});
