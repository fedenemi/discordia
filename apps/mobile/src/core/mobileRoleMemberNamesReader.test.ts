import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '@discordia/shared';
import { member, session } from '../../../../packages/shared/src/roles/testFixtures';

vi.mock('./config', () => ({
  loadMobileConfig: () => ({ apiBaseUrl: 'https://gateway.example.test' }),
}));
afterEach(() => {
  clearActiveSession();
  vi.unstubAllGlobals();
});

describe('native role-member name composition (pending DIS-196)', () => {
  it('exports a stable reader using the adapter public origin and renewed in-memory bearer', async () => {
    setActiveSession({ ...session, accessToken: 'renewed-native-test' });
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json([{ user_id: member.userId, name: 'Native member' }]),
      );
    vi.stubGlobal('fetch', fetcher);
    const first = await import('./mobileRolesAdapter');
    const second = await import('./mobileRolesAdapter');
    expect(first.mobileRoleMemberNamesReader).toBe(second.mobileRoleMemberNamesReader);
    const result = await first.mobileRoleMemberNamesReader(
      [member.userId],
      new AbortController().signal,
    );
    expect(result.get(member.userId)).toBe('Native member');
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      'https://gateway.example.test/api/v1/users/profile-names',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ user_ids: [member.userId] }),
      }),
    );
    const headers = new Headers(fetcher.mock.calls[0][1]?.headers);
    expect(headers.get('Authorization')).toBe('Bearer renewed-native-test');
    expect([...headers.keys()].some(key => key.startsWith('x-discordia-'))).toBe(false);
  });
});
