import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  deferred,
  session,
  serverId,
} from '../notifications/unreadLive.test-support';
import {
  createGatewayServerMetricsAdapter,
  metricPreset,
  membershipChartPoints,
  parseServerMetrics,
  ServerMetricError,
  validMetricPeriod,
  type MetricPeriod,
  type ServerIndicator,
  type ServerMetricsAdapter,
} from './serverMetrics';
import { useServerActivity, useServerMetrics } from './useServerMetrics';

const period = { startDate: '2026-01-01', endDate: '2026-01-02' };
const indicator: ServerIndicator = {
  count: 1,
  coverage_started_at: '2025-01-01T00:00:00Z',
  complete: true,
  asOf: '2026-01-03T00:00:00Z',
  daily: [
    { date: '2026-01-01', count: 1, complete: true },
    { date: '2026-01-02', count: 1, complete: true },
  ],
};
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
  vi.useRealTimers();
});
it('uses UTC calendar days and accepts at most 90 real, ordered dates', () => {
  expect(metricPreset(7, new Date('2026-10-24T00:10:00Z'))).toEqual({
    startDate: '2026-10-18',
    endDate: '2026-10-24',
  });
  expect(
    validMetricPeriod({ startDate: '2026-01-01', endDate: '2026-03-31' }),
  ).toBe(true);
  for (const bad of [
    { startDate: '2026-01-01', endDate: '2026-04-01' },
    { startDate: '2026-02-30', endDate: '2026-03-01' },
    { startDate: '2026-02-02', endDate: '2026-02-01' },
    { startDate: '9999-01-01', endDate: '9999-01-02' },
  ])
    expect(validMetricPeriod(bad)).toBe(false);
});
it('retains period-wide uniqueness and rejects foreign, incomplete or unsafe payloads', () => {
  const payload = {
    server_id: serverId,
    start_date: period.startDate,
    end_date: period.endDate,
    as_of: indicator.asOf,
    active_members: indicator,
    messages_sent: indicator,
  };
  expect(
    parseServerMetrics(payload, serverId, 'messages', period).active_members
      ?.count,
  ).toBe(1);
  for (const patch of [
    { server_id: 'other' },
    { start_date: '2026-01-02' },
    { active_members: { ...indicator, count: -1 } },
    { active_members: { ...indicator, daily: [] } },
    { messages_sent: { ...indicator, count: Number.MAX_SAFE_INTEGER + 1 } },
  ])
    expect(() =>
      parseServerMetrics(
        { ...payload, ...patch },
        serverId,
        'messages',
        period,
      ),
    ).toThrow();
});
it('uses Gateway bearer identity and bodyless observations, rejecting a denied read', async () => {
  const send = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  const adapter = createGatewayServerMetricsAdapter({
    apiBaseUrl: 'https://gateway.test',
    getAuthorization: () => ({ accessToken: 'test-only' }),
    fetch: send,
  });
  await adapter.observe(serverId, new AbortController().signal);
  expect(send.mock.calls[0][0]).toBe(
    `https://gateway.test/api/v1/messages/servers/${serverId}/activity`,
  );
  expect(send.mock.calls[0][1]).toMatchObject({
    method: 'POST',
    cache: 'no-store',
    headers: { Authorization: 'Bearer test-only' },
  });
  expect(send.mock.calls[0][1].body).toBeUndefined();
  send.mockResolvedValue(new Response(null, { status: 403 }));
  await expect(
    adapter.read('servers', serverId, period, new AbortController().signal),
  ).rejects.toMatchObject({ code: 'denied' });
});
it('discards superseded periods even when an adapter ignores cancellation', async () => {
  const pending = deferred<{ new_members: ServerIndicator }>();
  const read = vi
    .fn()
    .mockImplementation((owner: string, _id: string, p: MetricPeriod) =>
      owner === 'messages'
        ? Promise.resolve({})
        : p.startDate === period.startDate
          ? Promise.resolve({ new_members: indicator })
          : pending.promise,
    );
  const adapter = { read, observe: vi.fn() };
  const h = renderHook(() => useServerMetrics(serverId, adapter, true));
  act(() => h.result.current.apply(period));
  await waitFor(() =>
    expect(h.result.current.values.new_members?.count).toBe(1),
  );
  await act(async () =>
    pending.resolve({ new_members: { ...indicator, count: 99 } }),
  );
  expect(h.result.current.values.new_members?.count).toBe(1);
});
it('keeps owner failures independent and clears all observations on permission loss', async () => {
  const read = vi
    .fn()
    .mockImplementation((owner: string) =>
      owner === 'servers'
        ? Promise.resolve({ new_members: indicator, total_members: indicator })
        : Promise.reject(new Error('offline')),
    );
  const adapter = { read, observe: vi.fn() };
  const h = renderHook(() => useServerMetrics(serverId, adapter, true));
  await waitFor(() => expect(h.result.current.errors.messages).toBeTruthy());
  expect(h.result.current.values.new_members).toEqual(indicator);
  expect(h.result.current.values.total_members).toEqual(indicator);
  read.mockRejectedValue(new ServerMetricError('denied'));
  await act(async () => h.result.current.retry('messages'));
  expect(h.result.current.denied).toBe(true);
  expect(h.result.current.values).toEqual({});
});
it('retires results on session replacement and while the metrics section is inactive', async () => {
  const adapter = {
    read: vi
      .fn()
      .mockResolvedValue({ new_members: indicator, total_members: indicator }),
    observe: vi.fn(),
  };
  const h = renderHook(
    ({ active }) => useServerMetrics(serverId, adapter, active),
    { initialProps: { active: true } },
  );
  await waitFor(() => expect(h.result.current.values.new_members).toBeTruthy());
  h.rerender({ active: false });
  expect(h.result.current.values).toEqual({});
  act(() => clearActiveSession());
  expect(h.result.current.values).toEqual({});
});

it('parses membership as an end-date stock and accepts older owner responses', () => {
  const payload = {
    server_id: serverId,
    start_date: period.startDate,
    end_date: period.endDate,
    as_of: indicator.asOf,
    new_members: indicator,
  };
  expect(
    parseServerMetrics(payload, serverId, 'servers', period).total_members,
  ).toBeUndefined();
  const stock = {
    ...indicator,
    count: 1,
    daily: [
      { date: period.startDate, count: 3, complete: true },
      { date: period.endDate, count: 1, complete: true },
    ],
  };
  expect(
    parseServerMetrics(
      { ...payload, total_members: stock },
      serverId,
      'servers',
      period,
    ).total_members?.count,
  ).toBe(1);
  for (const invalid of [
    null,
    { ...stock, count: -1 },
    { ...stock, daily: [] },
  ])
    expect(() =>
      parseServerMetrics(
        { ...payload, total_members: invalid },
        serverId,
        'servers',
        period,
      ),
    ).toThrow();
});

it('preserves gaps, a zero baseline, single points and unchanged membership', () => {
  const single = membershipChartPoints({
    ...indicator,
    daily: [indicator.daily[0]],
  });
  expect(single.points[0].x).toBe(50);
  expect(single.segments).toHaveLength(0);
  const flat = membershipChartPoints(indicator);
  expect(flat.segments).toHaveLength(1);
  expect(flat.points[0].y).toBe(flat.points[1].y);
  const gap = membershipChartPoints({
    ...indicator,
    daily: [
      indicator.daily[0],
      { ...indicator.daily[0], count: null },
      { ...indicator.daily[1], count: 0 },
    ],
  });
  expect(gap.segments).toHaveLength(0);
  expect(gap.points.at(-1)?.y).toBe(92);
});

it('retires previous growth data when a successful older server omits the capability', async () => {
  const read = vi
    .fn()
    .mockImplementation((owner: string) =>
      Promise.resolve(
        owner === 'servers'
          ? { new_members: indicator, total_members: indicator }
          : {},
      ),
    );
  const adapter = { read, observe: vi.fn() };
  const h = renderHook(() => useServerMetrics(serverId, adapter, true));
  await waitFor(() =>
    expect(h.result.current.values.total_members).toEqual(indicator),
  );
  read.mockResolvedValue({ new_members: indicator });
  await act(async () => h.result.current.retry('servers'));
  expect(h.result.current.values.total_members).toBeUndefined();
  expect(h.result.current.values.new_members).toEqual(indicator);
});
it('records only foreground interactions and deduplicates a successful user/day observation', async () => {
  const adapter: ServerMetricsAdapter = {
    read: vi.fn(),
    observe: vi.fn().mockResolvedValue(undefined),
  };
  const h = renderHook(
    ({ visible }) => useServerActivity(serverId, adapter, visible),
    { initialProps: { visible: false } },
  );
  act(() => h.result.current());
  expect(adapter.observe).not.toHaveBeenCalled();
  h.rerender({ visible: true });
  await waitFor(() => expect(adapter.observe).toHaveBeenCalledTimes(1));
  await act(async () => h.result.current());
  expect(adapter.observe).toHaveBeenCalledTimes(1);
});
it('retries a failed observation only on subsequent foreground interaction', async () => {
  const observe = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue(undefined);
  const adapter = { read: vi.fn(), observe };
  const h = renderHook(() => useServerActivity(serverId, adapter, true));
  await act(async () => {});
  expect(observe).toHaveBeenCalledTimes(1);
  await act(async () => h.result.current());
  expect(observe).toHaveBeenCalledTimes(2);
});

it('does not turn navigation recovery into a retry of a failed reading observation', async () => {
  const adapter: ServerMetricsAdapter = {
    read: vi.fn(),
    observe: vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(undefined),
  };
  const h = renderHook(
    ({ readable }) => useServerActivity(serverId, adapter, true, readable),
    {
      initialProps: { readable: false },
    },
  );
  expect(adapter.observe).not.toHaveBeenCalled();
  h.rerender({ readable: true });
  await waitFor(() => expect(adapter.observe).toHaveBeenCalledTimes(1));
  await act(async () => Promise.resolve());
  h.rerender({ readable: false });
  h.rerender({ readable: true });
  await act(async () => Promise.resolve());
  expect(adapter.observe).toHaveBeenCalledTimes(1);
  await act(async () => h.result.current());
  expect(adapter.observe).toHaveBeenCalledTimes(2);
});
