import { apiRequest } from '../../lib/api/client';
import { ApiError } from '../../lib/api/http';

export type DateRange = { start: string; end: string };
export type Metric = {
  count: number | null;
  asOf: string;
  coverageStartedAt: string | null;
  complete: boolean;
};
export const metricDefinitions = [
  { id: 'users', name: 'Active users', path: '/v1/users/admin/metrics' },
  { id: 'servers', name: 'Servers created', path: '/v1/servers/admin/metrics' },
  { id: 'messages', name: 'Messages sent', path: '/v1/messages/admin/metrics' },
] as const;
export type MetricDefinition = (typeof metricDefinitions)[number];
export type Embed =
  { enabled: false } | { enabled: true; url: string; expiresAt: string };

export function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}
export function presetRange(days: number): DateRange {
  const end = utcToday();
  const start = new Date(`${end}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() - days + 1);
  return { start: start.toISOString().slice(0, 10), end };
}
function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}
function timestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}
export function rangeError(range: DateRange): string | null {
  if (!validDate(range.start) || !validDate(range.end))
    return 'Choose valid start and end dates.';
  if (range.start > range.end) return 'The start date must be on or before the end date.';
  if (range.end > utcToday()) return 'Choose a period ending today or earlier in UTC.';
  if ((Date.parse(range.end) - Date.parse(range.start)) / 86_400_000 >= 90)
    return 'Choose at most 90 inclusive UTC days.';
  return null;
}

/** Validate the observed period and coverage; missing history never becomes zero. */
export async function readMetric(
  definition: MetricDefinition,
  range: DateRange,
  signal?: AbortSignal,
): Promise<Metric> {
  const query = new URLSearchParams({ start_date: range.start, end_date: range.end });
  const value = await apiRequest(`${definition.path}?${query}`, { signal });
  if (!value || typeof value !== 'object') throw new ApiError(200, 'invalid_response');
  const body = value as Record<string, unknown>;
  const coverage = body.coverage_started_at;
  if (
    body.start_date !== range.start ||
    body.end_date !== range.end ||
    !(
      body.count === null ||
      (Number.isSafeInteger(body.count) && (body.count as number) >= 0)
    ) ||
    !timestamp(body.as_of) ||
    !(coverage === null || timestamp(coverage)) ||
    typeof body.complete !== 'boolean' ||
    (body.complete && body.count === null) ||
    body.complete !==
      (coverage === null ||
        Date.parse(coverage as string) <= Date.parse(`${range.start}T00:00:00Z`)) ||
    (coverage !== null && Date.parse(coverage as string) > Date.parse(body.as_of))
  )
    throw new ApiError(200, 'invalid_response');
  return {
    count: body.count as number | null,
    asOf: body.as_of,
    coverageStartedAt: coverage as string | null,
    complete: body.complete,
  };
}

/** Accept only our server-signed Datadog destination, never arbitrary iframe HTML. */
export async function readEmbed(signal?: AbortSignal): Promise<Embed> {
  const value = await apiRequest('/v1/users/admin/metrics/datadog-embed', { signal });
  if (!value || typeof value !== 'object') throw new ApiError(200, 'invalid_response');
  const body = value as Record<string, unknown>;
  if (body.enabled === false) return { enabled: false };
  if (
    body.enabled !== true ||
    typeof body.url !== 'string' ||
    !timestamp(body.expires_at)
  )
    throw new ApiError(200, 'invalid_response');
  let url: URL;
  try {
    url = new URL(body.url);
  } catch {
    throw new ApiError(200, 'invalid_response');
  }
  // Datadog serves secure shares from each site's sharing host (p.<site>).
  const hosts = [
    'p.datadoghq.com',
    'p.datadoghq.eu',
    'p.us3.datadoghq.com',
    'p.us5.datadoghq.com',
    'p.ap1.datadoghq.com',
    'p.ap2.datadoghq.com',
    'p.uk1.datadoghq.com',
  ];
  const localEmulator =
    import.meta.env.DEV &&
    url.origin === 'http://127.0.0.1:18007' &&
    url.pathname === '/dash/local';
  if (
    (!localEmulator &&
      (url.protocol !== 'https:' ||
        !hosts.includes(url.hostname) ||
        url.port ||
        !url.pathname.startsWith('/sb/secure-embed/'))) ||
    url.username ||
    url.password ||
    url.hash ||
    !/^[0-9a-f]{64}$/.test(url.searchParams.get('token') ?? '') ||
    !/^[0-9a-f]{32}$/.test(url.searchParams.get('nonce') ?? '') ||
    !/^\d+$/.test(url.searchParams.get('ts') ?? '') ||
    Date.parse(body.expires_at) <= Date.now()
  )
    throw new ApiError(200, 'invalid_response');
  return { enabled: true, url: url.href, expiresAt: body.expires_at };
}

// Each Datadog site serves its full product UI from one app host.
const datadogAppHosts = [
  'app.datadoghq.com',
  'app.datadoghq.eu',
  'us3.datadoghq.com',
  'us5.datadoghq.com',
  'ap1.datadoghq.com',
  'ap2.datadoghq.com',
  'uk1.datadoghq.com',
];

/**
 * Return the configured "Open in Datadog" dashboard link, or null to hide it.
 *
 * This is the second way staff reach the daily graphs, beside the signed embed.
 * It needs no grant from Users and keeps working when Datadog refuses to serve the
 * embed, but each viewer must sign in to the Discordia Datadog organization and
 * Datadog alone decides what they may see. The value is public build
 * configuration, so it may only name a dashboard page on a Datadog app host over
 * HTTPS. Another host, credentials, a port or a fragment hides the link instead
 * of sending staff to an arbitrary site. A query is kept so the link can preset
 * template variables such as `tpl_var_env`.
 */
export function datadogDashboardLink(
  value: string | undefined = import.meta.env.VITE_DATADOG_DASHBOARD_URL,
): string | null {
  const configured = value?.trim();
  if (!configured) return null;
  let url: URL;
  try {
    url = new URL(configured);
  } catch {
    return null;
  }
  if (
    url.protocol !== 'https:' ||
    !datadogAppHosts.includes(url.hostname) ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    !url.pathname.startsWith('/dashboard/')
  )
    return null;
  return url.href;
}

export function metricError(error: unknown): string {
  if (error instanceof ApiError && error.status === 403)
    return 'Staff access is required.';
  if (error instanceof ApiError && error.status === 422)
    return 'This UTC period is not valid.';
  return 'This metric is temporarily unavailable.';
}
