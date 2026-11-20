import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

const source = readFileSync(
  resolve(__dirname, '../../public/push-sw.js'),
  'utf8',
);

type Shown = { title: string; options: NotificationOptions; close: () => void };
type Handler = (event: {
  data?: { json: () => unknown };
  notification?: { close: () => void; data: unknown };
  waitUntil: (work: Promise<unknown>) => void;
}) => void;

/** The part of a browser window client the worker reads or calls. */
type AppWindow = {
  visibilityState?: string;
  focused?: boolean;
  focus?: () => Promise<unknown>;
  postMessage?: (message: unknown) => void;
};

const call = {
  call_id: '39600000-0000-4000-8000-000000000002',
  conversation_id: '39600000-0000-4000-8000-000000000003',
  caller_id: '39600000-0000-4000-8000-000000000004',
  title: 'Discordia',
};

/**
 * Run the real worker file against a minimal ServiceWorkerGlobalScope. The file
 * is plain script, so it is evaluated with `self` bound to this stand-in.
 */
function loadWorker(windows: AppWindow[] = []) {
  const handlers = new Map<string, Handler>();
  const shown: Shown[] = [];
  const opened = { postMessage: vi.fn() };
  const scope = {
    skipWaiting: vi.fn(),
    addEventListener: (type: string, handler: Handler) =>
      handlers.set(type, handler),
    clients: {
      matchAll: vi.fn(async () => windows),
      openWindow: vi.fn(async () => opened),
    },
    registration: {
      showNotification: vi.fn(
        async (title: string, options: NotificationOptions) => {
          const entry: Shown = {
            title,
            options,
            close: () => shown.splice(shown.indexOf(entry), 1),
          };
          // The browser replaces a notification that reuses a tag.
          const same = shown.findIndex(
            (item) => item.options.tag === options.tag,
          );
          if (options.tag && same >= 0) shown.splice(same, 1, entry);
          else shown.push(entry);
        },
      ),
      getNotifications: vi.fn(async ({ tag }: { tag: string }) =>
        shown.filter((item) => item.options.tag === tag),
      ),
    },
  };
  new Function('self', source)(scope);
  async function dispatch(type: string, event: Parameters<Handler>[0]) {
    let work: Promise<unknown> = Promise.resolve();
    handlers.get(type)?.({ ...event, waitUntil: (value) => (work = value) });
    await work;
  }
  return {
    scope,
    shown,
    opened,
    push: (data: unknown) =>
      dispatch('push', {
        data: { json: () => ({ data }) },
        waitUntil: () => undefined,
      }),
    click: (data: unknown) =>
      dispatch('notificationclick', {
        notification: { close: vi.fn(), data },
        waitUntil: () => undefined,
      }),
  };
}

describe('push service worker', () => {
  it('rings for an incoming call until the call stops ringing', async () => {
    const worker = loadWorker();
    await worker.push({ type: 'call', body: 'Llamada entrante', ...call });

    expect(worker.shown).toHaveLength(1);
    expect(worker.shown[0].options).toMatchObject({
      body: 'Llamada entrante',
      tag: call.call_id,
      requireInteraction: true,
      renotify: true,
    });

    await worker.push({ type: 'call_ended', outcome: 'answered', ...call });
    expect(worker.shown).toHaveLength(0);
  });

  it.each(['cancelled', 'no_answer', 'disconnected', 'transport_unavailable'])(
    'replaces the ring with a missed-call notice after %s',
    async (outcome) => {
      const worker = loadWorker();
      await worker.push({ type: 'call', body: 'Llamada entrante', ...call });
      await worker.push({
        type: 'call_ended',
        outcome,
        body: 'Llamada perdida',
        ...call,
      });

      expect(worker.shown).toHaveLength(1);
      expect(worker.shown[0].options).toMatchObject({
        body: 'Llamada perdida',
        tag: call.call_id,
      });
      expect(worker.shown[0].options.requireInteraction).toBeUndefined();
    },
  );

  it('leaves nothing when the call was rejected on another device', async () => {
    const worker = loadWorker();
    await worker.push({ type: 'call', body: 'Llamada entrante', ...call });
    await worker.push({
      type: 'call_ended',
      outcome: 'rejected',
      body: 'Llamada finalizada',
      ...call,
    });
    expect(worker.shown).toHaveLength(0);
  });

  it('shows nothing while a Discordia window is visible', async () => {
    const worker = loadWorker([{ visibilityState: 'visible', focused: false }]);
    await worker.push({ type: 'call', body: 'Llamada entrante', ...call });
    await worker.push({
      type: 'call_ended',
      outcome: 'no_answer',
      body: 'Llamada perdida',
      ...call,
    });
    await worker.push({ type: 'direct_message', message_id: call.call_id });
    expect(worker.shown).toHaveLength(0);
  });

  it('still closes a ring when a window became visible meanwhile', async () => {
    const windows: AppWindow[] = [];
    const worker = loadWorker(windows);
    await worker.push({ type: 'call', body: 'Llamada entrante', ...call });
    windows.push({ visibilityState: 'visible', focused: true });
    await worker.push({
      type: 'call_ended',
      outcome: 'cancelled',
      body: 'Llamada perdida',
      ...call,
    });
    expect(worker.shown).toHaveLength(0);
  });

  it('keeps message notices tagged by message and ignores unknown data', async () => {
    const worker = loadWorker();
    await worker.push({
      type: 'direct_message',
      message_id: 'm1',
      body: 'Nuevo',
    });
    await worker.push({ type: 'channel_activity', message_id: 'm2' });
    await worker.push({ type: 'call_ended', outcome: 'no_answer' });
    await worker.push(undefined);

    expect(worker.shown).toHaveLength(1);
    expect(worker.shown[0].options.tag).toBe('m1');
    expect(worker.shown[0].options.requireInteraction).toBeUndefined();
  });

  it('opens the app with the raw data when a notice is clicked', async () => {
    const data = { type: 'call', ...call };
    const closed = loadWorker();
    await closed.click(data);
    expect(closed.scope.clients.openWindow).toHaveBeenCalledWith('/home');
    expect(closed.opened.postMessage).toHaveBeenCalledWith({
      type: 'discordia.push.open',
      data,
    });

    const page = { focus: vi.fn(async () => page), postMessage: vi.fn() };
    const open = loadWorker([page]);
    await open.click(data);
    expect(page.focus).toHaveBeenCalled();
    expect(page.postMessage).toHaveBeenCalledWith({
      type: 'discordia.push.open',
      data,
    });
    expect(open.scope.clients.openWindow).not.toHaveBeenCalled();
  });
});
