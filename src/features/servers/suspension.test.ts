import { beforeEach, describe, expect, it, vi } from 'vitest';

import { apiRequest } from '../../lib/api/client';
import { ApiError } from '../../lib/api/http';
import { normalizeSuspensionReason, setServerSuspension } from './suspension';

vi.mock('../../lib/api/client', () => ({ apiRequest: vi.fn() }));
const id = '00000000-0000-4000-8000-000000000010';
const response = {
  server_id: id,
  suspended: true,
  access_version: 2,
  acted_at: '2026-10-21T12:00:00Z',
};
const request = vi.mocked(apiRequest);
beforeEach(() => {
  request.mockReset();
});

describe('server suspension adapter', () => {
  it('posts trimmed optional audit context with the abort signal', async () => {
    request.mockResolvedValue(response);
    const signal = new AbortController().signal;
    await setServerSuspension(id, true, '  Pending investigation  ', signal);
    expect(request).toHaveBeenCalledExactlyOnceWith(`/v1/servers/${id}/suspension`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Pending investigation' }),
      signal,
    });
  });

  it('sends an empty JSON object without a reason and no body on reactivation', async () => {
    request.mockResolvedValue(response);
    await setServerSuspension(id, true, '   ');
    expect(request.mock.calls[0]![1]!.body).toBe('{}');
    request.mockResolvedValue({ ...response, suspended: false });
    await setServerSuspension(id, false);
    expect(request.mock.calls[1]![1]).toEqual({ method: 'DELETE', signal: undefined });
  });

  it.each([
    'a'.repeat(501),
    'audit\nreason',
    'audit\treason',
    'audit\0reason',
    'audit\u2028reason',
    'audit\u200breason',
    'audit\u00a0reason',
  ])('rejects invalid audit context before sending', async reason => {
    await expect(setServerSuspension(id, true, reason)).rejects.toMatchObject({
      code: 'invalid_suspension_reason',
    });
    expect(request).not.toHaveBeenCalled();
  });

  it('accepts printable Unicode audit context and bounds Unicode characters', () => {
    expect(normalizeSuspensionReason('  Investigación 🔎  ')).toBe('Investigación 🔎');
    expect(normalizeSuspensionReason('🔎'.repeat(500))).toHaveLength(1000);
  });

  it('rejects invalid IDs before constructing paths', async () => {
    await expect(setServerSuspension('../admin', true)).rejects.toMatchObject({
      code: 'invalid_server_id',
    });
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    null,
    {},
    { ...response, server_id: '00000000-0000-4000-8000-000000000020' },
    { ...response, suspended: false },
    { ...response, suspended: 'true' },
    { ...response, access_version: 0 },
    { ...response, access_version: 1.5 },
    { ...response, access_version: Number.MAX_SAFE_INTEGER + 1 },
    { ...response, access_version: '2' },
    { ...response, acted_at: '2026-10-21' },
    { ...response, acted_at: 'not a date' },
  ])('rejects an invalid acknowledgement without replaying', async value => {
    request.mockResolvedValue(value);
    await expect(setServerSuspension(id, true)).rejects.toMatchObject({
      code: 'invalid_response',
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('propagates expected failures without retrying', async () => {
    request.mockRejectedValue(new ApiError(0, 'connection_failed'));
    await expect(setServerSuspension(id, true)).rejects.toMatchObject({
      code: 'connection_failed',
    });
    expect(request).toHaveBeenCalledTimes(1);
  });
});
