import { beforeEach, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '../auth/activeSession';
import {
  createGatewayInvitationRedemption,
  InvitationJoinError,
  parseInvitationToken,
} from './redeemInvitation';

const serverId = '71ee01ef-ea66-4631-aa56-e8ffdc9ca65c';
const membershipId = 'c69d55f7-3b0d-4fa2-90e7-4bd6b54e693a';
const session = {
  accessToken: 'access-only-in-memory',
  tokenType: 'Bearer' as const,
  accessTokenExpiresAt: '2099-01-01T00:00:00Z',
  sessionExpiresAt: '2099-01-02T00:00:00Z',
  identity: { userId: 'user-1', sessionId: 'login-1', isStaff: false },
};

beforeEach(() => {
  clearActiveSession();
  setActiveSession(session);
});

it('reads the same exact bearer from Web and Android fragments', () => {
  const token = 'a'.repeat(43);
  expect(parseInvitationToken(`/invite#token=${token}`)).toBe(token);
  expect(parseInvitationToken(`discordia://invite#token=${token}`)).toBe(token);
  expect(parseInvitationToken('/invite#token=short')).toBeUndefined();
  expect(
    parseInvitationToken(`/invite#token=${token}&other=1`),
  ).toBeUndefined();
});

it.each([
  [201, true],
  [200, false],
])('redeems status %i through Gateway', async (status, joined) => {
  const fetcher = vi.fn().mockResolvedValue(
    new Response(
      JSON.stringify({
        server_id: serverId,
        membership_id: membershipId,
        joined,
      }),
      { status },
    ),
  );
  const redeem = createGatewayInvitationRedemption(
    'https://gateway.test/',
    fetcher,
  );
  await expect(
    redeem('private-bearer', new AbortController().signal),
  ).resolves.toEqual({ serverId, joined });
  const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
  expect(url).toBe('https://gateway.test/api/v1/servers/invitations/redeem');
  expect(init.headers).toMatchObject({
    Authorization: 'Bearer access-only-in-memory',
  });
  expect(JSON.parse(init.body as string)).toEqual({ token: 'private-bearer' });
});

it('keeps invalid and banned outcomes indistinguishable', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValue(new Response('{}', { status: 404 }));
  const redeem = createGatewayInvitationRedemption(
    'https://gateway.test',
    fetcher,
  );
  await expect(
    redeem('private-bearer', new AbortController().signal),
  ).rejects.toMatchObject({ code: 'unavailable' });
  expect(fetcher.mock.calls[0][0]).not.toContain('private-bearer');
});

it('rejects a late result from a different login and never exposes its server', async () => {
  let finish!: (value: Response) => void;
  const fetcher = vi.fn().mockImplementation(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  const pending = createGatewayInvitationRedemption(
    'https://gateway.test',
    fetcher,
  )('private-bearer', new AbortController().signal);
  setActiveSession({
    ...session,
    identity: { ...session.identity, sessionId: 'login-2' },
  });
  finish(
    new Response(
      JSON.stringify({
        server_id: serverId,
        membership_id: membershipId,
        joined: true,
      }),
      { status: 201 },
    ),
  );
  await expect(pending).rejects.toMatchObject({ code: 'session_expired' });
});

it('treats lost responses as uncertain and checks response shape', async () => {
  const failed = createGatewayInvitationRedemption(
    'https://gateway.test',
    vi.fn().mockRejectedValue(new Error('network detail')),
  );
  await expect(
    failed('private-bearer', new AbortController().signal),
  ).rejects.toMatchObject({ code: 'uncertain' });
  const malformed = createGatewayInvitationRedemption(
    'https://gateway.test',
    vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          server_id: serverId,
          membership_id: membershipId,
          joined: false,
        }),
        { status: 201 },
      ),
    ),
  );
  await expect(
    malformed('private-bearer', new AbortController().signal),
  ).rejects.toBeInstanceOf(InvitationJoinError);
});
