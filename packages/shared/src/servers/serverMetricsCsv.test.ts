import { expect, it } from 'vitest';
import { createServerMetricsCsv } from './serverMetricsCsv';
import { type MetricPeriod, type ServerIndicator } from './serverMetrics';

const id = '00000000-0000-4000-8000-000000000089';
const period = { startDate: '2026-01-01', endDate: '2026-01-02' };
function indicator(
  count: number | null,
  p: MetricPeriod = period,
): ServerIndicator {
  const length =
    (Date.parse(p.endDate) - Date.parse(p.startDate)) / 86400000 + 1;
  return {
    count,
    complete: count !== null,
    coverage_started_at: '2025-01-01T00:00:00Z',
    asOf: '2026-04-01T00:00:00Z',
    daily: Array.from({ length }, (_, i) => ({
      date: new Date(Date.parse(p.startDate) + i * 86400000)
        .toISOString()
        .slice(0, 10),
      count,
      complete: count !== null,
    })),
  };
}
it('keeps exact unique totals, daily counts, and each owner observation time', () => {
  const csv = createServerMetricsCsv(id, period, {
    active_members: indicator(1),
    messages_sent: indicator(2),
    new_members: { ...indicator(0), asOf: '2026-04-01T00:00:02Z' },
  });
  const rows = csv.contents
    .slice(1)
    .trimEnd()
    .split('\r\n')
    .map((row) => row.split(','));
  expect(csv.filename).toBe(`server-metrics_${id}_2026-01-01_2026-01-02.csv`);
  expect(csv.mimeType).toBe('text/csv;charset=utf-8');
  expect(
    Array.from(new TextEncoder().encode(csv.contents).slice(0, 3)),
  ).toEqual([239, 187, 191]);
  expect(rows[0]).toEqual([
    'row_type',
    'server_id',
    'start_date',
    'end_date',
    'date',
    'metric',
    'count',
    'complete',
    'coverage_started_at',
    'as_of',
  ]);
  expect(rows).toHaveLength(10);
  expect(rows[1]).toEqual([
    'period_total',
    id,
    period.startDate,
    period.endDate,
    '',
    'active_members',
    '1',
    'true',
    '2025-01-01T00:00:00Z',
    '2026-04-01T00:00:00Z',
  ]);
  expect(rows[3][9]).toBe('2026-04-01T00:00:02Z');
  expect(rows.slice(4).map((row) => [row[4], row[5]])).toEqual([
    ['2026-01-01', 'active_members'],
    ['2026-01-01', 'messages_sent'],
    ['2026-01-01', 'new_members'],
    ['2026-01-02', 'active_members'],
    ['2026-01-02', 'messages_sent'],
    ['2026-01-02', 'new_members'],
  ]);
  expect(
    rows.filter((row) => row[5] === 'active_members').map((row) => row[6]),
  ).toEqual(['1', '1', '1']);
});
it('distinguishes known zero, unknown history, and partially covered counts', () => {
  const csv = createServerMetricsCsv(id, period, {
    active_members: indicator(null),
    messages_sent: indicator(0),
    new_members: {
      ...indicator(1),
      complete: false,
      daily: [
        { date: period.startDate, count: null, complete: false },
        { date: period.endDate, count: 1, complete: false },
      ],
    },
  });
  expect(csv.contents).toContain(',active_members,,false,');
  expect(csv.contents).toContain(',messages_sent,0,true,');
  expect(csv.contents).toContain(',new_members,1,false,');
  expect(csv.contents).toContain('2026-01-01,new_members,,false,');
  expect(csv.contents.endsWith('\r\n')).toBe(true);
});
it('exports all 90 dates without expanding the authorized maximum period', () => {
  const p = { startDate: '2026-01-01', endDate: '2026-03-31' };
  const values = {
    active_members: indicator(1, p),
    messages_sent: indicator(0, p),
    new_members: indicator(0, p),
  };
  expect(
    createServerMetricsCsv(id, p, values).contents.trimEnd().split('\r\n'),
  ).toHaveLength(274);
  expect(() =>
    createServerMetricsCsv(id, { ...p, endDate: '2026-04-01' }, values),
  ).toThrow();
});
it('rejects missing indicators and unsafe server references rather than emitting a partial file', () => {
  expect(() =>
    createServerMetricsCsv(id, period, { new_members: indicator(0) }),
  ).toThrow();
  expect(() =>
    createServerMetricsCsv('=external()', period, {
      active_members: indicator(1),
      messages_sent: indicator(0),
      new_members: indicator(0),
    }),
  ).toThrow();
});
