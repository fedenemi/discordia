import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '@discordia/shared';
import {
  serverId,
  roleId,
  wireRole,
  session,
} from '../../../../packages/shared/src/roles/testFixtures';

vi.mock('./config', () => ({
  loadMobileConfig: () => ({ apiBaseUrl: 'https://gateway.example.test' }),
}));
afterEach(() => {
  clearActiveSession();
  vi.unstubAllGlobals();
});

describe('configured native roles adapter (DIS-188)', () => {
  it('uses one stable configured adapter and the real authenticated Gateway GET/PUT contract without a fixture fallback', async () => {
    setActiveSession(session);
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            roles: [wireRole],
            access_version: '1',
            next_cursor: null,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ...wireRole, is_default: true }), { status: 200 }),
      );
    vi.stubGlobal('fetch', fetcher);
    const { mobileRolesAdapter } = await import('./mobileRolesAdapter');
    const { mobileRolesAdapter: sameAdapter } = await import('./mobileRolesAdapter');
    expect(sameAdapter).toBe(mobileRolesAdapter);
    const signal = new AbortController().signal;
    await mobileRolesAdapter.list(serverId, null, signal);
    await mobileRolesAdapter.selectDefault(serverId, { roleId }, signal);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenNthCalledWith(
      1,
      'https://gateway.example.test/api/v1/servers/' + serverId + '/roles?limit=50',
      expect.objectContaining({ method: 'GET', cache: 'no-store' }),
    );
    expect(fetcher).toHaveBeenNthCalledWith(
      2,
      'https://gateway.example.test/api/v1/servers/' + serverId + '/default-role',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ role_id: roleId }),
        cache: 'no-store',
      }),
    );
    const headers = new Headers(fetcher.mock.calls[1][1].headers);
    expect(headers.has('authorization')).toBe(true);
    expect(headers.has('x-user-id')).toBe(false);
  });
});
