import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { PUSH_OPEN_MESSAGE } from './webPush';

// The worker is a plain public script; evaluate it against a minimal worker global.
const source = readFileSync(
  resolve(process.cwd(), 'public/push-sw.js'),
  'utf8',
);
type Listener = (event: Record<string, unknown>) => void;
type WindowClient = {
  visibilityState: string;
  focused: boolean;
  focus: ReturnType<typeof vi.fn>;
  postMessage: ReturnType<typeof vi.fn>;
};
const data = {
  type: 'mention',
  server_id: '78000000-0000-4000-8000-000000000001',
  channel_id: '78000000-0000-4000-8000-000000000002',
  message_id: '78000000-0000-4000-8000-000000000003',
  title: 'Discordia',
  body: 'Nueva mención',
};

function loadWorker(windows: WindowClient[] = []) {
  const listeners = new Map<string, Listener>();
  const opened = { postMessage: vi.fn() };
  const worker = {
    addEventListener: (type: string, listener: Listener) =>
      listeners.set(type, listener),
    skipWaiting: vi.fn(),
    clients: {
      matchAll: vi.fn(async () => windows),
      openWindow: vi.fn(async () => opened),
    },
    registration: { showNotification: vi.fn(async () => undefined) },
  };
  new Function('self', source)(worker);
  async function dispatch(type: string, event: Record<string, unknown>) {
    let pending: Promise<unknown> | undefined;
    listeners.get(type)!({
      ...event,
      waitUntil: (promise: Promise<unknown>) => {
        pending = promise;
      },
    });
    await pending;
  }
  const push = (payload: unknown) =>
    dispatch('push', {
      data: {
        json: () => {
          if (payload instanceof Error) throw payload;
          return payload;
        },
      },
    });
  return { worker, opened, dispatch, push };
}
const windowClient = (visibilityState: string, focused = false) => ({
  visibilityState,
  focused,
  focus: vi.fn(async function (this: unknown) {
    return this;
  }),
  postMessage: vi.fn(),
});

it('shows a tagged data notice only without a visible Discordia window', async () => {
  const hidden = loadWorker([windowClient('hidden')]);
  await hidden.push({ data, from: '1234' });
  expect(hidden.worker.clients.matchAll).toHaveBeenCalledWith({
    type: 'window',
    includeUncontrolled: true,
  });
  expect(hidden.worker.registration.showNotification).toHaveBeenCalledWith(
    'Discordia',
    { body: 'Nueva mención', data, tag: data.message_id },
  );

  for (const client of [
    windowClient('visible'),
    windowClient('hidden', true),
  ]) {
    const visible = loadWorker([client]);
    await visible.push({ data });
    expect(visible.worker.registration.showNotification).not.toHaveBeenCalled();
  }
});

it('ignores malformed or unknown payloads', async () => {
  const { push, worker } = loadWorker();
  await push(new Error('not json'));
  await push({ data: { ...data, type: 'channel_activity' } });
  await push({ notification: { title: 'x' } });
  expect(worker.registration.showNotification).not.toHaveBeenCalled();
});

it('focuses an existing window and relays the clicked data', async () => {
  const client = windowClient('hidden');
  const { dispatch, worker } = loadWorker([client]);
  const close = vi.fn();
  await dispatch('notificationclick', { notification: { data, close } });
  expect(close).toHaveBeenCalledOnce();
  expect(client.focus).toHaveBeenCalledOnce();
  expect(client.postMessage).toHaveBeenCalledWith({
    type: PUSH_OPEN_MESSAGE,
    data,
  });
  expect(worker.clients.openWindow).not.toHaveBeenCalled();
});

it('opens the app home when no window exists', async () => {
  const { dispatch, worker, opened } = loadWorker();
  await dispatch('notificationclick', {
    notification: { data, close: vi.fn() },
  });
  expect(worker.clients.openWindow).toHaveBeenCalledWith('/home');
  expect(opened.postMessage).toHaveBeenCalledWith({
    type: PUSH_OPEN_MESSAGE,
    data,
  });
});
