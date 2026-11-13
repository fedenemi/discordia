/** Staff-declared status is independent of probe health. Validate the versioned
 * projection before showing an operational result; failures must never look green. */
export const platformServices = [
  'gateway',
  'users',
  'servers',
  'communications',
  'notifications',
] as const;
export type PlatformService = (typeof platformServices)[number];
export type PlatformState = 'operational' | 'degraded' | 'maintenance';
export type PlatformIncident = {
  id: string;
  title: string;
  description: string;
  kind: Exclude<PlatformState, 'operational'>;
  services: PlatformService[];
  created_at: string;
  resolved_at: string | null;
};
export type PlatformSnapshot = {
  status: PlatformState;
  active_count: number;
  incidents: PlatformIncident[];
  next_cursor: string | null;
  services: { id: PlatformService; name: string }[];
};
export const isIncidentId = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object';
const timestamp = (value: unknown): value is string =>
  typeof value === 'string' &&
  /(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
  Number.isFinite(Date.parse(value));

export function parsePlatformIncident(value: unknown): PlatformIncident {
  if (
    !record(value) ||
    !isIncidentId(value.id) ||
    typeof value.title !== 'string' ||
    !value.title.trim() ||
    [...value.title].length > 120 ||
    typeof value.description !== 'string' ||
    !value.description.trim() ||
    [...value.description].length > 2000 ||
    !['degraded', 'maintenance'].includes(String(value.kind)) ||
    !Array.isArray(value.services) ||
    value.services.length < 1 ||
    value.services.length > 5 ||
    new Set(value.services).size !== value.services.length ||
    !value.services.every((id) => platformServices.includes(id)) ||
    !timestamp(value.created_at) ||
    (value.resolved_at !== null &&
      (!timestamp(value.resolved_at) ||
        Date.parse(value.resolved_at) < Date.parse(value.created_at)))
  )
    throw new Error('platform_status_unavailable');
  return value as PlatformIncident;
}

export function parsePlatformSnapshot(value: unknown): PlatformSnapshot {
  if (
    !record(value) ||
    !['operational', 'degraded', 'maintenance'].includes(
      String(value.status),
    ) ||
    !Number.isSafeInteger(value.active_count) ||
    Number(value.active_count) < 0 ||
    !Array.isArray(value.incidents) ||
    value.incidents.length > 50 ||
    (value.next_cursor !== null && !isIncidentId(value.next_cursor)) ||
    !Array.isArray(value.services) ||
    value.services.length !== platformServices.length ||
    !value.services.every(
      (service) =>
        record(service) &&
        platformServices.includes(service.id as PlatformService) &&
        typeof service.name === 'string' &&
        service.name.length > 0,
    ) ||
    new Set(value.services.map((service) => service.id)).size !==
      platformServices.length
  )
    throw new Error('platform_status_unavailable');
  const incidents = value.incidents.map(parsePlatformIncident);
  if (
    incidents.some((incident) => incident.resolved_at !== null) ||
    new Set(incidents.map((incident) => incident.id)).size !==
      incidents.length ||
    incidents.length > Number(value.active_count) ||
    (value.status === 'operational') !== (value.active_count === 0) ||
    (value.status === 'maintenance' &&
      incidents.some((incident) => incident.kind === 'degraded')) ||
    (value.next_cursor !== null && value.next_cursor !== incidents.at(-1)?.id)
  )
    throw new Error('platform_status_unavailable');
  return { ...value, incidents } as PlatformSnapshot;
}
