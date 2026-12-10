import {
  ServerMetricError,
  validMetricPeriod,
  type MetricName,
  type MetricPeriod,
  type MetricValues,
} from './serverMetrics';

export type ServerMetricsCsv = Readonly<{
  filename: string;
  contents: string;
  mimeType: 'text/csv;charset=utf-8';
}>;

/** The platform marks the irreversible download/share dispatch synchronously.
 * Preparation remains cancellable until then; native recipients may read later. */
export type ServerMetricsDelivery = (
  file: ServerMetricsCsv,
  context: Readonly<{ signal: AbortSignal; beginHandoff: () => boolean }>,
) => Promise<void>;

const names: readonly MetricName[] = [
  'active_members',
  'messages_sent',
  'new_members',
];
const header =
  'row_type,server_id,start_date,end_date,date,metric,count,complete,coverage_started_at,as_of';

function cell(value: string | number | boolean | null) {
  const text = value === null ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Serialize validated owner snapshots without inventing a shared observation time.
 * Period active users are authoritative distinct counts, never sums of daily users.
 * Fixed identifiers and UUID/date metadata keep user-authored spreadsheet formulas
 * out of this format. Empty counts preserve unknown history separately from zero. */
export function createServerMetricsCsv(
  serverId: string,
  period: MetricPeriod,
  values: MetricValues,
): ServerMetricsCsv {
  if (
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(serverId) ||
    !validMetricPeriod(period) ||
    names.some((name) => !values[name])
  )
    throw new ServerMetricError('temporary');
  const row = (name: MetricName, index?: number) => {
    const metric = values[name]!;
    const day = index === undefined ? undefined : metric.daily[index];
    return [
      day ? 'daily' : 'period_total',
      serverId,
      period.startDate,
      period.endDate,
      day?.date ?? '',
      name,
      day ? day.count : metric.count,
      day ? day.complete : metric.complete,
      metric.coverage_started_at,
      metric.asOf,
    ]
      .map(cell)
      .join(',');
  };
  const rows = names.map((name) => row(name));
  values.active_members!.daily.forEach((_, index) => {
    names.forEach((name) => rows.push(row(name, index)));
  });
  return {
    filename: `server-metrics_${serverId}_${period.startDate}_${period.endDate}.csv`,
    contents: `\uFEFF${[header, ...rows].join('\r\n')}\r\n`,
    mimeType: 'text/csv;charset=utf-8',
  };
}
