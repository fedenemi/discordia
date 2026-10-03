import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '@discordia/shared';
import {
  mobileUnreadLiveAdapter,
  bindMobileUnreadLifecycle,
} from './mobileUnreadLiveAdapter';
import {
  TestSocket,
  serverId,
  session,
} from '../../../../packages/shared/src/notifications/unreadLive.test-support';

const native = vi.hoisted(() => ({
  state: 'active',
  callbacks: new Set<(state: string) => void>(),
  randomUUID: vi.fn(() => '20000000-0000-4000-8000-000000000071'),
}));
vi.mock('./config', () => ({
  loadMobileConfig: () => ({ apiBaseUrl: 'https://gateway.test/api/v1' }),
}));
vi.mock('expo-crypto', () => ({ randomUUID: native.randomUUID }));
vi.mock('react-native', () => ({
  AppState: {
    get currentState() {
      return native.state;
    },
    addEventListener: (_name: string, callback: (state: string) => void) => {
      native.callbacks.add(callback);
      return { remove: () => native.callbacks.delete(callback) };
    },
  },
}));

beforeEach(() => {
  TestSocket.instances = [];
  native.state = 'active';
  vi.stubGlobal('WebSocket', TestSocket);
  setActiveSession(session);
});
afterEach(() => {
  clearActiveSession();
  native.callbacks.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Android unread live transport and lifecycle (T4 / AC5)', () => {
  it('uses native bearer headers and Expo UUIDs at the existing platform boundary', () => {
    vi.stubGlobal('crypto', undefined);
    const listener = { onControl: vi.fn(), onStatus: vi.fn(), onError: vi.fn() };
    const controller = new AbortController();
    const connection = mobileUnreadLiveAdapter.connect(listener, controller.signal);
    connection.setScopes([serverId], '0');
    const socket = TestSocket.instances[0];
    expect(socket.url).toBe('wss://gateway.test/ws');
    expect(socket.protocols).toEqual([]);
    expect(socket.options).toEqual({
      headers: { Authorization: `Bearer ${session.accessToken}` },
    });
    socket.open();
    socket.emit({ type: 'connected' });
    expect(native.randomUUID).toHaveBeenCalled();
    expect(socket.commands('notification.subscribe.v1')[0].request_id).toBe(
      '20000000-0000-4000-8000-000000000071',
    );
    controller.abort();
    expect(socket.close).toHaveBeenCalled();
    setActiveSession({ ...session, accessToken: 'dis-271-renewed-native-token' });
    const replacement = mobileUnreadLiveAdapter.connect(
      listener,
      new AbortController().signal,
    );
    expect(TestSocket.instances[1].options?.headers.Authorization).toBe(
      'Bearer dis-271-renewed-native-token',
    );
    replacement.close();
  });

  it('suspends when backgrounded and resumes on foreground, then removes its listener', () => {
    const owner = { suspend: vi.fn(), resume: vi.fn() };
    const stop = bindMobileUnreadLifecycle(owner);
    const initialResume = owner.resume.mock.calls.length;
    native.callbacks.forEach(callback => callback('background'));
    expect(owner.suspend).toHaveBeenCalledOnce();
    native.callbacks.forEach(callback => callback('active'));
    expect(owner.resume).toHaveBeenCalledTimes(initialResume + 1);
    stop();
    expect(native.callbacks.size).toBe(0);
  });

  it('starts suspended when attached while the app is already in background', () => {
    native.state = 'background';
    const owner = { suspend: vi.fn(), resume: vi.fn() };
    const stop = bindMobileUnreadLifecycle(owner);
    expect(owner.suspend).toHaveBeenCalledOnce();
    expect(owner.resume).not.toHaveBeenCalled();
    stop();
  });
});
