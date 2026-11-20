import { apiRequest } from '../../lib/api/client';
import { ApiError } from '../../lib/api/http';
import {
  parsePlatformIncident,
  parsePlatformSnapshot,
  type PlatformIncident,
  type PlatformService,
} from './contract';

export type Publication = {
  id: string;
  title: string;
  description: string;
  kind: 'degraded' | 'maintenance';
  services: PlatformService[];
};
const path = '/v1/platform-status';
export async function readStatus(cursor: string | null, signal: AbortSignal) {
  return parsePlatformSnapshot(
    await apiRequest(`${path}${cursor ? `?cursor=${cursor}` : ''}`, { signal }),
  );
}

/** A retained command ID makes explicit retries safe even after an unknown result.
 * The shared client alone owns renewal/replay after Gateway rejects a session. */
export async function publishIncident(command: Publication, signal: AbortSignal) {
  const result = parsePlatformIncident(
    await apiRequest(`${path}/incidents`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(command),
    }),
  );
  if (
    result.id !== command.id ||
    result.title !== command.title ||
    result.description !== command.description ||
    result.kind !== command.kind ||
    [...result.services].sort().join() !== [...command.services].sort().join()
  )
    throw new ApiError(0, 'invalid_response');
  return result;
}

export async function resolveIncident(incident: PlatformIncident, signal: AbortSignal) {
  const result = parsePlatformIncident(
    await apiRequest(`${path}/incidents/${incident.id}/resolution`, {
      method: 'POST',
      signal,
    }),
  );
  if (result.id !== incident.id || result.resolved_at === null)
    throw new ApiError(0, 'invalid_response');
  return result;
}

export function statusError(error: unknown) {
  if (error instanceof ApiError && error.status === 403)
    return 'Current staff permission is required.';
  if (error instanceof ApiError && error.status === 409)
    return 'This publication ID was already used. Check the current status before starting another notice.';
  if (error instanceof ApiError && error.status === 422)
    return 'Check the title, description and selected services.';
  if (error instanceof ApiError && error.status === 404)
    return 'This incident no longer exists.';
  return 'The result could not be confirmed. Check the current status below or explicitly retry the same command.';
}
