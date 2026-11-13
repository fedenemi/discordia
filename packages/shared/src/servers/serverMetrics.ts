/** Server-scoped indicators use exact owner totals; daily uniques are never added. */
export type MetricPeriod = Readonly<{ startDate: string; endDate: string }>;
export type MetricDay = Readonly<{
  date: string;
  count: number | null;
  complete: boolean;
}>;
export type ServerIndicator = Readonly<{
  count: number | null;
  coverage_started_at: string;
  complete: boolean;
  daily: readonly MetricDay[];
  asOf: string;
}>;
export type MetricName =
  'new_members' | 'active_members' | 'messages_sent' | 'total_members';
export type MetricOwner = 'servers' | 'messages';
export type MetricValues = Partial<Record<MetricName, ServerIndicator>>;
export type ServerMetricsAdapter = Readonly<{
  read(
    owner: MetricOwner,
    serverId: string,
    period: MetricPeriod,
    signal: AbortSignal,
  ): Promise<MetricValues>;
  observe(serverId: string, signal: AbortSignal): Promise<void>;
}>;
export class ServerMetricError extends Error {
  constructor(public code: 'denied' | 'temporary' | 'validation') {
    super(code);
  }
}
export const metricLabels: Record<MetricName, string> = {
  total_members: 'Evolución de miembros',
  active_members: 'Miembros activos',
  messages_sent: 'Mensajes enviados',
  new_members: 'Nuevos miembros',
};

export function metricCoverageText(metric: ServerIndicator) {
  const coverage =
    metric.count === null
      ? 'No hay datos para este período.'
      : metric.complete
        ? 'Período cubierto.'
        : 'Datos parciales.';
  // These are instants, so display them in the device's time zone. The API's
  // UTC calendar-day buckets and requested period remain unchanged.
  const formatter = new Intl.DateTimeFormat('es-AR', {
    dateStyle: 'short',
    timeStyle: 'short',
    hourCycle: 'h23',
  });
  return `${coverage} Seguimiento desde ${formatter.format(new Date(metric.coverage_started_at))}. Actualizado: ${formatter.format(new Date(metric.asOf))}. Hora local.`;
}

export function metricEmptyText(metric: ServerIndicator) {
  return metric.complete
    ? 'No hubo actividad en este período.'
    : 'No se registró actividad en la parte disponible del período.';
}
export function metricPreset(days: number, now = new Date()): MetricPeriod {
  const endDate = now.toISOString().slice(0, 10);
  const start = new Date(`${endDate}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() - days + 1);
  return { startDate: start.toISOString().slice(0, 10), endDate };
}
function validDate(value: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
export function validMetricPeriod(period: MetricPeriod) {
  return (
    validDate(period.startDate) &&
    validDate(period.endDate) &&
    period.startDate <= period.endDate &&
    period.endDate <= metricPreset(1).endDate &&
    (Date.parse(period.endDate) - Date.parse(period.startDate)) / 86400000 < 90
  );
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function count(value: unknown) {
  return (
    value === null ||
    (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
  );
}
function timestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}
function parseIndicator(
  value: unknown,
  period: MetricPeriod,
  asOf: string,
): ServerIndicator {
  if (
    !record(value) ||
    !count(value.count) ||
    typeof value.complete !== 'boolean' ||
    !timestamp(value.coverage_started_at) ||
    !Array.isArray(value.daily)
  )
    throw new ServerMetricError('temporary');
  const length =
    (Date.parse(period.endDate) - Date.parse(period.startDate)) / 86400000 + 1;
  if (value.daily.length !== length) throw new ServerMetricError('temporary');
  value.daily.forEach((day: unknown, i: number) => {
    const expected = new Date(Date.parse(period.startDate) + i * 86400000)
      .toISOString()
      .slice(0, 10);
    if (
      !record(day) ||
      day.date !== expected ||
      !count(day.count) ||
      typeof day.complete !== 'boolean'
    )
      throw new ServerMetricError('temporary');
  });
  return { ...value, asOf } as ServerIndicator;
}
export function parseServerMetrics(
  value: unknown,
  id: string,
  owner: MetricOwner,
  period: MetricPeriod,
): MetricValues {
  if (
    !record(value) ||
    value.server_id !== id ||
    value.start_date !== period.startDate ||
    value.end_date !== period.endDate ||
    !timestamp(value.as_of)
  )
    throw new ServerMetricError('temporary');
  const keys: MetricName[] =
    owner === 'servers' ? ['new_members'] : ['active_members', 'messages_sent'];
  if (owner === 'servers' && value.total_members !== undefined)
    keys.push('total_members');
  return Object.fromEntries(
    keys.map((key) => [
      key,
      parseIndicator(value[key], period, value.as_of as string),
    ]),
  );
}

/** Normalize known daily counts without connecting a line across unknown history.
 * The vertical scale starts at zero. A single known date remains a visible point;
 * unchanged membership remains a horizontal line, independent of activity totals.
 */
export function membershipChartPoints(metric: ServerIndicator) {
  const maximum = Math.max(1, ...metric.daily.map((day) => day.count ?? 0));
  const positions = metric.daily.map((day, index) =>
    day.count === null
      ? null
      : {
          date: day.date,
          x:
            metric.daily.length === 1
              ? 50
              : 8 + (84 * index) / (metric.daily.length - 1),
          y: 92 - (84 * day.count) / maximum,
        },
  );
  const points = positions.filter((point) => point !== null);
  const segments = positions.flatMap((point, index) => {
    const previous = positions[index - 1];
    return point && previous ? [{ from: previous, to: point }] : [];
  });
  return { maximum, points, segments };
}
type Options = {
  apiBaseUrl: string;
  getAuthorization: () => { accessToken: string } | undefined;
  fetch?: typeof fetch;
};
/** Own caller cancellation and the deadline through response-body validation. */
async function request(
  options: Options,
  id: string,
  suffix: string,
  signal: AbortSignal,
  owner: MetricOwner,
  period?: MetricPeriod,
) {
  const auth = options.getAuthorization();
  if (!auth) throw new ServerMetricError('denied');
  if (
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) ||
    (period && !validMetricPeriod(period))
  )
    throw new ServerMetricError('validation');
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  const timer = setTimeout(abort, 10000);
  const path = owner === 'servers' ? `servers/${id}` : `messages/servers/${id}`;
  const query = period
    ? `?start_date=${period.startDate}&end_date=${period.endDate}`
    : '';
  try {
    const response = await (options.fetch ?? globalThis.fetch)(
      `${options.apiBaseUrl.replace(/\/$/, '')}/api/v1/${path}/${suffix}${query}`,
      {
        method: period ? 'GET' : 'POST',
        signal: controller.signal,
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${auth.accessToken}`,
          Accept: 'application/json',
        },
      },
    );
    if ([401, 403, 404].includes(response.status))
      throw new ServerMetricError('denied');
    if (response.status === 422) throw new ServerMetricError('validation');
    if (response.status !== (period ? 200 : 204))
      throw new ServerMetricError('temporary');
    return period
      ? parseServerMetrics(await response.json(), id, owner, period)
      : undefined;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}
export function createGatewayServerMetricsAdapter(
  options: Options,
): ServerMetricsAdapter {
  return {
    async read(owner, id, period, signal) {
      return (await request(options, id, 'metrics', signal, owner, period))!;
    },
    async observe(id, signal) {
      await request(options, id, 'activity', signal, 'messages');
    },
  };
}
