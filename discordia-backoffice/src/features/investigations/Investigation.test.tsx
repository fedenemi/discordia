import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sessionStore } from '../../lib/auth/session';
import { ServerInvestigationPage } from '../../pages/ServerInvestigationPage';
import { UserInvestigationPage } from '../../pages/UserInvestigationPage';
import { browserSessionSupport, json, sessionBody } from '../../test/session';
import { SessionGate } from '../auth/SessionGate';
import { presetRange } from '../metrics/metrics';

const userId = '00000000-0000-4000-8000-0000000000aa';
const serverId = '00000000-0000-4000-8000-0000000000bb';
const staffId = '00000000-0000-4000-8000-0000000000cc';
const reporterId = '00000000-0000-4000-8000-0000000000dd';
const at = '2026-10-01T12:00:00Z';
let fetchMock: ReturnType<typeof vi.fn>;

function accountBody(overrides: Record<string, unknown> = {}) {
  return {
    account: {
      id: userId,
      email: 'ada@example.test',
      name: 'Ada',
      status: 'active',
      created_at: '2026-09-01T00:00:00Z',
    },
    activity: {
      start_date: '2026-10-13',
      end_date: '2026-11-11',
      active_days: ['2026-11-09', '2026-11-01'],
      tracking_started_at: '2026-09-01T00:00:00Z',
    },
    account_actions: [
      {
        id: '00000000-0000-4000-8000-000000000101',
        action: 'reactivated',
        origin: 'staff',
        actor_user_id: staffId,
        actor_name: 'Grace',
        created_at: at,
      },
    ],
    more_account_actions: false,
    ...overrides,
  };
}
function report(overrides: Record<string, unknown> = {}) {
  return {
    id: '00000000-0000-4000-8000-000000000201',
    server_id: serverId,
    reporter_user_id: reporterId,
    request_id: '00000000-0000-4000-8000-000000000202',
    target: { type: 'user', user_id: userId },
    reason: 'Repeated spam links',
    status: 'pending',
    created_at: at,
    resolved_at: null,
    resolved_by_user_id: null,
    ...overrides,
  };
}
function audit(overrides: Record<string, unknown> = {}) {
  return {
    id: '00000000-0000-4000-8000-000000000301',
    action: 'user_banned',
    actor_user_id: staffId,
    target_user_id: userId,
    occurred_at: at,
    channel_id: null,
    message_id: null,
    ...overrides,
  };
}
function communityBody() {
  return {
    user_id: userId,
    memberships: [
      {
        server_id: serverId,
        server_name: 'Study group',
        joined_at: at,
        is_owner: false,
        suspended_at: null,
      },
    ],
    more_memberships: false,
    reports: [report()],
    more_reports: true,
    moderation_actions: [audit({ server_id: serverId })],
    more_moderation_actions: false,
  };
}
function serverBody(suspended: string | null = null) {
  return {
    server: {
      id: serverId,
      name: 'Study group',
      created_at: '2026-08-01T00:00:00Z',
      suspended_at: suspended,
      member_count: 7,
      owner_user_id: staffId,
    },
    reports: [
      report({ status: 'dismissed', resolved_at: at, resolved_by_user_id: staffId }),
    ],
    more_reports: false,
    moderation_actions: [audit()],
    more_moderation_actions: false,
  };
}
function indicator(counts: Record<string, number>) {
  const range = presetRange(30);
  const daily = Array.from({ length: 30 }, (_, index) => {
    const date = new Date(`${range.start}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + index);
    const key = date.toISOString().slice(0, 10);
    return { date: key, count: counts[key] ?? 0, complete: true };
  });
  return {
    count: Object.values(counts).reduce((sum, value) => sum + value, 0),
    coverage_started_at: '2026-01-01T00:00:00Z',
    complete: true,
    daily,
  };
}
function activityBody() {
  const range = presetRange(30);
  return {
    server_id: serverId,
    start_date: range.start,
    end_date: range.end,
    as_of: new Date().toISOString(),
    messages_sent: indicator({ [range.end]: 12 }),
    active_members: indicator({ [range.end]: 3 }),
  };
}
function route(input: string) {
  const path = new URL(input).pathname;
  if (path === '/api/v1/users/sessions/refresh') return json(sessionBody());
  if (path === `/api/v1/users/admin/${userId}`) return json(accountBody());
  if (path === `/api/v1/servers/admin/users/${userId}/investigation`)
    return json(communityBody());
  if (path === `/api/v1/servers/admin/${serverId}/investigation`)
    return json(serverBody());
  if (path === `/api/v1/messages/admin/servers/${serverId}/metrics`)
    return json(activityBody());
  return json({ detail: 'unexpected' }, 500);
}
function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/login" element={<p>Login required</p>} />
        <Route element={<SessionGate />}>
          <Route path="/users/:userId" element={<UserInvestigationPage />} />
          <Route path="/servers/:serverId" element={<ServerInvestigationPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}
/** Dossier requests only; session lifecycle calls belong to SessionGate. */
function requests() {
  return fetchMock.mock.calls
    .map(([input, options]) => ({
      path: new URL(input as string).pathname,
      method: (options as RequestInit).method ?? 'GET',
      authorization: new Headers((options as RequestInit).headers).get('Authorization'),
    }))
    .filter(request => !request.path.startsWith('/api/v1/users/sessions'));
}

beforeEach(async () => {
  browserSessionSupport();
  fetchMock = vi.fn().mockResolvedValueOnce(json(sessionBody()));
  vi.stubGlobal('fetch', fetchMock);
  await sessionStore.signIn('staff@example.test', 'test-only-password');
  fetchMock.mockImplementation((input: string) => Promise.resolve(route(input)));
});
afterEach(() => {
  cleanup();
  sessionStore.invalidate();
  vi.unstubAllGlobals();
});

describe('user investigation', () => {
  it('composes Users and Servers evidence through the authenticated client', async () => {
    renderAt(`/users/${userId}`);
    await screen.findByText('ada@example.test');
    await screen.findByText('Study group');
    const account = screen.getByRole('region', { name: 'Account' });
    expect(within(account).getByText('Active')).toBeTruthy();
    expect(account.textContent).toContain('Active on 2 of the last 30 UTC days');
    expect(account.textContent).toContain('Last active on 2026-11-09');
    expect(within(account).getByText('Account reactivated')).toBeTruthy();
    const community = screen.getByRole('region', { name: 'Community' });
    expect(within(community).getByText('“Repeated spam links”')).toBeTruthy();
    expect(within(community).getByText('User banned')).toBeTruthy();
    expect(
      within(community).getByText('Only the newest 20 reports are shown.'),
    ).toBeTruthy();
    expect(
      within(community).getByRole('link', { name: 'Study group' }).getAttribute('href'),
    ).toBe(`/servers/${serverId}`);
    expect(
      requests()
        .map(request => request.path)
        .sort(),
    ).toEqual([
      `/api/v1/servers/admin/users/${userId}/investigation`,
      `/api/v1/users/admin/${userId}`,
    ]);
    expect(
      requests().every(request => request.authorization?.startsWith('Bearer ')),
    ).toBe(true);
  });

  it('keeps an owner failure local and retries only that owner', async () => {
    let failures = 1;
    fetchMock.mockImplementation((input: string) =>
      Promise.resolve(
        input.includes('/servers/admin/users/') && failures-- > 0
          ? json({ detail: 'private upstream detail' }, 503)
          : route(input),
      ),
    );
    renderAt(`/users/${userId}`);
    const community = await screen.findByRole('region', { name: 'Community' });
    await within(community).findByText(
      'Community evidence could not be loaded. Try again.',
    );
    expect(document.body.textContent).not.toContain('private upstream detail');
    await screen.findByText('ada@example.test');
    fireEvent.click(within(community).getByRole('button', { name: 'Retry community' }));
    await within(community).findByText('Study group');
    expect(
      requests().filter(request => request.path.includes('/users/admin/')),
    ).toHaveLength(1);
  });

  it('denies non-staff responses without showing evidence', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(json({ detail: 'Platform staff required' }, 403)),
    );
    renderAt(`/users/${userId}`);
    expect(await screen.findAllByText('Staff access is required.')).toHaveLength(2);
    expect(screen.queryByText('ada@example.test')).toBeNull();
  });

  it('rejects malformed owner responses and invalid route IDs before rendering', async () => {
    fetchMock.mockImplementation((input: string) =>
      Promise.resolve(
        input.includes('/users/admin/')
          ? json(accountBody({ more_account_actions: 'no' }))
          : route(input),
      ),
    );
    const view = renderAt(`/users/${userId}`);
    await screen.findByText('This account returned an unexpected response. Try again.');
    view.unmount();
    fetchMock.mockClear();
    renderAt('/users/not-a-uuid');
    await screen.findByText('This user ID is not valid.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('suspends from the dossier with the existing confirmation and rereads Users', async () => {
    renderAt(`/users/${userId}`);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Suspend ada@example.test' }),
    );
    fetchMock.mockImplementation((input: string, options: RequestInit) =>
      Promise.resolve(
        options.method === 'POST'
          ? new Response(null, { status: 204 })
          : input.includes('/users/admin/')
            ? json(
                accountBody({
                  account: { ...accountBody().account, status: 'suspended' },
                }),
              )
            : route(input),
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirm suspension' }));
    await screen.findByText(/is suspended\. Its sessions have been revoked\./);
    await waitFor(() => expect(screen.getByText('Suspended')).toBeTruthy());
    expect(requests().some(request => request.method === 'POST')).toBe(true);
    expect(requests().find(request => request.method === 'POST')?.path).toBe(
      `/api/v1/users/admin/${userId}/suspensions`,
    );
  });

  it('reactivates a suspended account from the dossier after confirmation and rereads Users', async () => {
    let reactivated = false;
    const suspended = accountBody({
      account: { ...accountBody().account, status: 'suspended' },
    });
    fetchMock.mockImplementation((input: string, options: RequestInit) => {
      if (options.method === 'POST') {
        reactivated = true;
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      return Promise.resolve(
        input.includes('/users/admin/')
          ? json(reactivated ? accountBody() : suspended)
          : route(input),
      );
    });
    renderAt(`/users/${userId}`);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Reactivate ada@example.test' }),
    );
    expect(requests().some(request => request.method === 'POST')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reactivation' }));
    await screen.findByText(/is active\. The user must sign in again\./);
    await screen.findByRole('button', { name: 'Suspend ada@example.test' });
    expect(
      within(screen.getByRole('region', { name: 'Account' })).getByText('Active'),
    ).toBeTruthy();
    expect(requests().find(request => request.method === 'POST')?.path).toBe(
      `/api/v1/users/admin/${userId}/reactivations`,
    );
  });
});

describe('server investigation', () => {
  it('composes Servers and Communications evidence', async () => {
    renderAt(`/servers/${serverId}`);
    const server = await screen.findByRole('region', { name: 'Server' });
    await within(server).findByText('Study group');
    expect(within(server).getByText('7')).toBeTruthy();
    expect(within(server).getByText('dismissed')).toBeTruthy();
    expect(within(server).getByText('User banned')).toBeTruthy();
    const activity = screen.getByRole('region', { name: 'Messaging activity' });
    await within(activity).findByText('12', { selector: 'strong' });
    expect(within(activity).getByRole('table')).toBeTruthy();
    const range = presetRange(30);
    const metricCall = fetchMock.mock.calls.find(([input]) =>
      (input as string).includes('/messages/admin/servers/'),
    );
    const url = new URL(metricCall![0] as string);
    expect([
      url.searchParams.get('start_date'),
      url.searchParams.get('end_date'),
    ]).toEqual([range.start, range.end]);
  });

  it('rejects activity that names another server', async () => {
    fetchMock.mockImplementation((input: string) =>
      Promise.resolve(
        input.includes('/messages/admin/servers/')
          ? json({ ...activityBody(), server_id: staffId })
          : route(input),
      ),
    );
    renderAt(`/servers/${serverId}`);
    await screen.findByText(
      'Messaging activity returned an unexpected response. Try again.',
    );
    await screen.findByText('Study group');
  });

  it('shows a missing server without hiding the other owner', async () => {
    fetchMock.mockImplementation((input: string) =>
      Promise.resolve(
        input.includes('/investigation')
          ? json({ detail: 'Server not found' }, 404)
          : route(input),
      ),
    );
    renderAt(`/servers/${serverId}`);
    await screen.findByText('This server was not found.');
    await screen.findByText(/messages sent by/);
  });

  it('reuses confirmed suspension and rereads the dossier', async () => {
    renderAt(`/servers/${serverId}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Suspend server' }));
    fetchMock.mockImplementation((input: string, options: RequestInit) =>
      Promise.resolve(
        options.method === 'POST'
          ? json({
              server_id: serverId,
              suspended: true,
              access_version: 2,
              acted_at: at,
            })
          : input.includes('/investigation')
            ? json(serverBody(at))
            : route(input),
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirm suspension' }));
    await screen.findByText(/suspension confirmed/);
    await screen.findByRole('button', { name: 'Reactivate server' });
    expect(requests().find(request => request.method === 'POST')?.path).toBe(
      `/api/v1/servers/${serverId}/suspension`,
    );
  });
});
