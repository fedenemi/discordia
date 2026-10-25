import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  deferred,
  session,
  serverId,
} from '../notifications/unreadLive.test-support';
import { useServerMetrics } from './useServerMetrics';
import {
  ServerMetricError,
  type MetricOwner,
  type ServerIndicator,
  type ServerMetricsAdapter,
} from './serverMetrics';
import type { ServerMetricsDelivery } from './serverMetricsCsv';
import { useLayoutEffect } from 'react';

const period = { startDate: '2026-01-01', endDate: '2026-01-01' };
const value: ServerIndicator = {
  count: 1,
  complete: true,
  coverage_started_at: '2025-01-01T00:00:00Z',
  asOf: '2026-01-02T00:00:00Z',
  daily: [{ date: period.startDate, count: 1, complete: true }],
};
const values = {
  new_members: value,
  active_members: value,
  messages_sent: value,
};
const reads = (owner: MetricOwner) =>
  owner === 'servers'
    ? { new_members: value }
    : { active_members: value, messages_sent: value };
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

it('retires a replaced scope during commit, before a queued platform dispatch', async () => {
  const finished = deferred<void>();
  let context: Parameters<ServerMetricsDelivery>[1] | undefined;
  let admitted: boolean | undefined;
  const adapter: ServerMetricsAdapter = {
    read: vi.fn(async (owner) => reads(owner)),
    observe: vi.fn(),
  };
  const h = renderHook(
    ({ id }) => {
      const model = useServerMetrics(id, adapter, true);
      useLayoutEffect(() => {
        if (id !== serverId) admitted = context?.beginHandoff();
      }, [id]);
      return model;
    },
    { initialProps: { id: serverId } },
  );
  act(() => h.result.current.apply(period));
  act(() => h.result.current.requestExport());
  let completion!: Promise<void>;
  act(() => {
    completion = h.result.current.exportCsv(async (_, c) => {
      context = c;
      await finished.promise;
    });
  });
  await waitFor(() => expect(context).toBeDefined());
  act(() => h.rerender({ id: '00000000-0000-4000-8000-000000000099' }));
  expect(admitted).toBe(false);
  expect(context!.signal.aborted).toBe(true);
  await act(async () => {
    finished.resolve();
    await completion;
  });
});
async function setup() {
  const read = vi
    .fn<ServerMetricsAdapter['read']>()
    .mockImplementation(async (owner) => reads(owner));
  const adapter: ServerMetricsAdapter = { read, observe: vi.fn() };
  const hook = renderHook(
    ({ id, enabled }) => useServerMetrics(id, adapter, enabled),
    { initialProps: { id: serverId, enabled: true } },
  );
  await act(async () => hook.result.current.apply(period));
  await waitFor(() => expect(hook.result.current.loading.messages).toBe(false));
  read.mockClear();
  act(() => hook.result.current.requestExport());
  return { ...hook, read };
}
it('requires consent and rereads both owners for the applied period before delivery', async () => {
  const h = await setup();
  const deliver = vi.fn<ServerMetricsDelivery>(async (_, context) => {
    expect(context.beginHandoff()).toBe(true);
  });
  h.read.mockImplementation(async (owner) => ({
    ...reads(owner),
    ...(owner === 'messages' ? { messages_sent: { ...value, count: 9 } } : {}),
  }));
  await act(async () => h.result.current.exportCsv(deliver));
  expect(h.read).toHaveBeenCalledTimes(2);
  expect(h.read.mock.calls.map((call) => call.slice(0, 3))).toEqual([
    ['servers', serverId, period],
    ['messages', serverId, period],
  ]);
  expect(deliver.mock.calls[0][0].contents).toContain(',messages_sent,9,true,');
  expect(h.result.current.values.messages_sent?.count).toBe(1);
  expect(h.result.current.exportConfirmation).toBe(false);
  await act(async () => h.result.current.exportCsv(deliver));
  expect(deliver).toHaveBeenCalledTimes(1);
});
it.each(['servers', 'messages'] as const)(
  'withholds the whole file when %s fails and rereads on explicit retry',
  async (failed) => {
    const h = await setup();
    const deliver = vi.fn();
    h.read.mockImplementation(async (owner) => {
      if (owner === failed) throw new Error('private provider detail');
      return reads(owner);
    });
    await act(async () => h.result.current.exportCsv(deliver));
    expect(deliver).not.toHaveBeenCalled();
    expect(h.result.current.exportError).toBe(
      'No pudimos exportar las métricas. Intentá de nuevo.',
    );
    expect(h.result.current.exportConfirmation).toBe(true);
    expect(h.result.current.values).toEqual(values);
    h.read.mockImplementation(async (owner) => reads(owner));
    await act(async () => h.result.current.exportCsv(deliver));
    expect(h.read).toHaveBeenCalledTimes(4);
    expect(deliver).toHaveBeenCalledTimes(1);
  },
);
it('clears protected values and consent when fresh authorization is denied', async () => {
  const h = await setup();
  h.read.mockRejectedValue(new ServerMetricError('denied'));
  const deliver = vi.fn();
  await act(async () => h.result.current.exportCsv(deliver));
  expect(deliver).not.toHaveBeenCalled();
  expect(h.result.current.denied).toBe(true);
  expect(h.result.current.values).toEqual({});
  expect(h.result.current.exportConfirmation).toBe(false);
});
it('rejects incomplete owner data and safe-translates delivery errors', async () => {
  const h = await setup();
  const deliver = vi.fn();
  h.read.mockResolvedValue({});
  await act(async () => h.result.current.exportCsv(deliver));
  expect(deliver).not.toHaveBeenCalled();
  h.read.mockImplementation(async (owner) => reads(owner));
  deliver.mockRejectedValue(new Error('private filesystem detail'));
  await act(async () => h.result.current.exportCsv(deliver));
  expect(h.result.current.exportError).not.toContain('private');
  expect(h.result.current.exportStatus).toBe('idle');
});
it.each(['cancel', 'period', 'server', 'session', 'inactive'] as const)(
  'retires late reads on %s and prevents duplicate confirmations',
  async (change) => {
    const h = await setup();
    const pending = deferred<typeof values>();
    h.read.mockReturnValue(pending.promise);
    const deliver = vi.fn();
    let completion!: Promise<void>;
    act(() => {
      completion = h.result.current.exportCsv(deliver);
      void h.result.current.exportCsv(deliver);
    });
    expect(h.read).toHaveBeenCalledTimes(2);
    const signal = h.read.mock.calls[0][3];
    act(() => {
      if (change === 'cancel') h.result.current.cancelExport();
      if (change === 'period')
        h.result.current.apply({
          startDate: '2026-01-02',
          endDate: '2026-01-02',
        });
      if (change === 'server')
        h.rerender({
          id: '00000000-0000-4000-8000-000000000099',
          enabled: true,
        });
      if (change === 'inactive') h.rerender({ id: serverId, enabled: false });
      if (change === 'session')
        setActiveSession({
          ...session,
          identity: { ...session.identity, sessionId: 'replacement' },
        });
    });
    expect(signal.aborted).toBe(true);
    await act(async () => {
      pending.resolve(values);
      await completion;
    });
    expect(deliver).not.toHaveBeenCalled();
    expect(h.result.current.exportConfirmation).toBe(false);
  },
);
it('fences asynchronous platform preparation before dispatch', async () => {
  const h = await setup();
  const ready = deferred<void>();
  let context!: Parameters<ServerMetricsDelivery>[1];
  const deliver: ServerMetricsDelivery = async (_, c) => {
    context = c;
    await ready.promise;
    expect(c.beginHandoff()).toBe(false);
  };
  let completion!: Promise<void>;
  act(() => {
    completion = h.result.current.exportCsv(deliver);
  });
  await waitFor(() => expect(context).toBeDefined());
  act(() => h.result.current.cancelExport());
  expect(context.signal.aborted).toBe(true);
  await act(async () => {
    ready.resolve();
    await completion;
  });
});
it('keeps a dispatched native handoff alive through background and prevents another export', async () => {
  const h = await setup();
  const ready = deferred<void>();
  let signal!: AbortSignal;
  const deliver: ServerMetricsDelivery = async (_, c) => {
    expect(c.beginHandoff()).toBe(true);
    signal = c.signal;
    await ready.promise;
  };
  let completion!: Promise<void>;
  act(() => {
    completion = h.result.current.exportCsv(deliver);
  });
  await waitFor(() => expect(h.result.current.exportStatus).toBe('handoff'));
  act(() => h.rerender({ id: serverId, enabled: false }));
  expect(signal.aborted).toBe(false);
  act(() => h.rerender({ id: serverId, enabled: true }));
  expect(h.result.current.exportStatus).toBe('handoff');
  const another = vi.fn();
  await act(async () => h.result.current.exportCsv(another));
  expect(another).not.toHaveBeenCalled();
  await act(async () => {
    ready.resolve();
    await completion;
  });
  expect(h.result.current.exportStatus).toBe('idle');
  expect(h.result.current.exportConfirmation).toBe(false);
});
