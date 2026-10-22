import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../lib/api/http';
import { sessionStore } from '../../lib/auth/session';
import { LoginPage } from '../../pages/LoginPage';
import { UsersPage } from '../../pages/UsersPage';
import { browserSessionSupport, deferred, json, sessionBody } from '../../test/session';
import { SessionGate } from '../auth/SessionGate';
import { listUsers, type UserSummary } from './directory';
import { UserDirectory } from './UserDirectory';

const ada: UserSummary = {
  id: '10000000-0000-4000-8000-000000000001',
  email: 'ada@example.test',
  name: 'Ada Lovelace',
  status: 'active',
  created_at: '2026-10-19T12:00:00Z',
};
const grace: UserSummary = {
  ...ada,
  id: '10000000-0000-4000-8000-000000000002',
  email: 'grace@example.test',
  name: 'Grace Hopper',
  status: 'suspended',
};
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  browserSessionSupport();
  fetchMock = vi.fn().mockResolvedValueOnce(json(sessionBody()));
  vi.stubGlobal('fetch', fetchMock);
  await sessionStore.signIn('staff@example.test', 'password');
  fetchMock.mockReset();
});
afterEach(() => {
  cleanup();
  sessionStore.invalidate();
  vi.unstubAllGlobals();
});

function page(users: UserSummary[] = [ada], next: string | null = null) {
  return json({ users, next_cursor: next });
}
function apply(q: string, status = '') {
  fireEvent.change(screen.getByLabelText('Email or name'), { target: { value: q } });
  fireEvent.change(screen.getByLabelText('Account status'), {
    target: { value: status },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Search users' }));
}
function lastUrl() {
  return new URL(fetchMock.mock.calls.at(-1)![0]);
}

describe('user directory', () => {
  it('loads through the shared Bearer client and applies combined prefix/status filters on submit', async () => {
    fetchMock.mockResolvedValueOnce(page()).mockResolvedValueOnce(page([grace]));
    render(<UserDirectory />);
    expect(screen.getByRole('status').textContent).toContain('Loading');
    await screen.findByText(ada.email);
    expect(fetchMock.mock.calls[0]![1].headers.get('Authorization')).toBe(
      'Bearer header.payload.signature',
    );
    expect(fetchMock.mock.calls[0]![1].credentials).toBe('omit');
    fireEvent.change(screen.getByLabelText('Email or name'), { target: { value: 'gr' } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    apply('  gr  ', 'suspended');
    await screen.findByText(grace.email);
    expect(lastUrl().pathname).toBe('/api/v1/users/admin');
    expect(Object.fromEntries(lastUrl().searchParams)).toEqual({
      limit: '50',
      q: 'gr',
      status: 'suspended',
    });
    expect(screen.queryByText(ada.email)).toBeNull();
    expect(screen.queryByRole('button', { name: `Suspend ${grace.email}` })).toBeNull();
  });

  it('uses cursor history for next/previous and restarts when filters change', async () => {
    fetchMock
      .mockResolvedValueOnce(page([ada], ada.id))
      .mockResolvedValueOnce(page([grace]))
      .mockResolvedValueOnce(page([ada], ada.id))
      .mockResolvedValueOnce(page([grace]))
      .mockResolvedValueOnce(page([]));
    render(<UserDirectory />);
    await screen.findByText(ada.email);
    expect(
      (screen.getByRole('button', { name: 'Previous' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText(grace.email);
    expect(lastUrl().searchParams.get('cursor')).toBe(ada.id);
    expect(screen.getByText('Page 2')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    await screen.findByText(ada.email);
    expect(lastUrl().searchParams.has('cursor')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText(grace.email);
    apply('missing', 'active');
    await screen.findByText('No users match these filters.');
    expect(lastUrl().searchParams.has('cursor')).toBe(false);
    expect(screen.getByText('Page 1')).toBeTruthy();
  });

  it('ignores an old response even when the transport resolves after cancellation', async () => {
    const old = deferred<Response>();
    fetchMock.mockReturnValueOnce(old.promise).mockResolvedValueOnce(page([grace]));
    render(<UserDirectory />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    apply('gr');
    await screen.findByText(grace.email);
    expect(fetchMock.mock.calls[0]![1].signal.aborted).toBe(true);
    await act(async () => {
      old.resolve(page([ada]));
    });
    await waitFor(() => expect(screen.queryByText(ada.email)).toBeNull());
    expect(screen.getByText(grace.email)).toBeTruthy();
  });

  it('aborts an outstanding read on unmount', async () => {
    const pending = deferred<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    const view = render(<UserDirectory />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    view.unmount();
    expect(fetchMock.mock.calls[0]![1].signal.aborted).toBe(true);
    pending.resolve(page());
  });

  it('reports stale cursors safely and restarts the same filters', async () => {
    fetchMock
      .mockResolvedValueOnce(page([ada], ada.id))
      .mockResolvedValueOnce(json({ detail: 'private data' }, 422))
      .mockResolvedValueOnce(page([grace]));
    render(<UserDirectory />);
    await screen.findByText(ada.email);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'no longer available',
    );
    expect(screen.queryByText(/private data/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Restart from first page' }));
    await screen.findByText(grace.email);
    expect(lastUrl().searchParams.has('cursor')).toBe(false);
    expect(screen.getByText('Page 1')).toBeTruthy();
  });

  it.each([403, 503])(
    'handles %s without clearing staff auth, leaking errors or retrying automatically',
    async status => {
      fetchMock
        .mockResolvedValueOnce(json({ detail: 'private upstream' }, status))
        .mockResolvedValueOnce(page());
      render(<UserDirectory />);
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain(
        status === 403 ? 'permission' : 'could not be loaded',
      );
      expect(alert.textContent).not.toContain('private upstream');
      expect(sessionStore.getSnapshot().status).toBe('authenticated');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await screen.findByText(ada.email);
    },
  );

  it('recovers a network failure and refreshes externally changed account state', async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(page())
      .mockResolvedValueOnce(page([{ ...ada, status: 'suspended' }]));
    render(<UserDirectory />);
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText(ada.email);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh users' }));
    await screen.findByText('Suspended');
    expect(screen.queryByRole('button', { name: `Suspend ${ada.email}` })).toBeNull();
  });

  it.each([
    { user: ada, action: 'Suspend', command: 'suspension', path: 'suspensions', q: 'ad' },
    {
      user: grace,
      action: 'Reactivate',
      command: 'reactivation',
      path: 'reactivations',
      q: 'gr',
    },
  ])(
    'reviews $command, cancels without sending and reloads the filtered first page',
    async ({ user, action, command, path, q }) => {
      fetchMock
        .mockResolvedValueOnce(page([user]))
        .mockResolvedValueOnce(page([user], user.id))
        .mockResolvedValueOnce(page([user]))
        .mockResolvedValueOnce(new Response(null, { status: 204 }))
        .mockResolvedValueOnce(page([]));
      render(<UserDirectory />);
      await screen.findByText(user.email);
      apply(q, user.status);
      await screen.findByText(user.email);
      fireEvent.click(screen.getByRole('button', { name: 'Next' }));
      await screen.findByText('Page 2');
      fireEvent.click(screen.getByRole('button', { name: `${action} ${user.email}` }));
      expect(screen.getByText(`${user.name} — ${user.email}`)).toBeTruthy();
      expect(
        (screen.getByRole('button', { name: 'Search users' }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);
      expect(
        (screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled,
      ).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(fetchMock).toHaveBeenCalledTimes(3);
      fireEvent.click(screen.getByRole('button', { name: `${action} ${user.email}` }));
      fireEvent.click(screen.getByRole('button', { name: `Confirm ${command}` }));
      await screen.findByRole('button', { name: 'Back to users' });
      await screen.findByText('No users match these filters.');
      expect(lastUrl().searchParams.get('q')).toBe(q);
      expect(lastUrl().searchParams.get('status')).toBe(user.status);
      expect(lastUrl().searchParams.has('cursor')).toBe(false);
      expect(screen.getByText('Page 1')).toBeTruthy();
      expect(fetchMock.mock.calls[3]![0]).toContain(`/${user.id}/${path}`);
      fireEvent.click(screen.getByRole('button', { name: 'Back to users' }));
      expect(screen.queryByRole('button', { name: `Confirm ${command}` })).toBeNull();
    },
  );

  it.each([
    { user: ada, action: 'Suspend', command: 'suspension', result: 'is suspended' },
    { user: grace, action: 'Reactivate', command: 'reactivation', result: 'is active' },
  ])(
    'keeps confirmed $command visible even if refreshing the list fails',
    async ({ user, action, command, result }) => {
      fetchMock
        .mockResolvedValueOnce(page([user]))
        .mockResolvedValueOnce(new Response(null, { status: 204 }))
        .mockResolvedValueOnce(json({ detail: 'unavailable' }, 503));
      render(<UserDirectory />);
      await screen.findByText(user.email);
      fireEvent.click(screen.getByRole('button', { name: `${action} ${user.email}` }));
      fireEvent.click(screen.getByRole('button', { name: `Confirm ${command}` }));
      await screen.findByRole('alert');
      expect(screen.getByRole('status').textContent).toContain(result);
      expect(screen.getByRole('button', { name: 'Back to users' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: `Confirm ${command}` })).toBeNull();
    },
  );

  it('shows the reloaded active state and Suspend action after reactivation', async () => {
    fetchMock
      .mockResolvedValueOnce(page([grace]))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(page([{ ...grace, status: 'active' }]));
    render(<UserDirectory />);
    await screen.findByText(grace.email);
    fireEvent.click(screen.getByRole('button', { name: `Reactivate ${grace.email}` }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reactivation' }));
    await screen.findByRole('cell', { name: 'Active' });
    fireEvent.click(screen.getByRole('button', { name: 'Back to users' }));
    expect(screen.getByRole('button', { name: `Suspend ${grace.email}` })).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: `Reactivate ${grace.email}` }),
    ).toBeNull();
  });

  it('hides directory data when the shared client ends a rejected session', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ code: 'invalid_session' }, 401))
      .mockResolvedValueOnce(json({ code: 'invalid_session' }, 401));
    render(
      <MemoryRouter initialEntries={['/users']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route element={<SessionGate />}>
            <Route path="/users" element={<UsersPage />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Staff sign in' });
    expect(screen.queryByRole('region', { name: 'User directory' })).toBeNull();
  });

  it('does not fetch the directory when the protected route has no session', async () => {
    sessionStore.invalidate();
    render(
      <MemoryRouter initialEntries={['/users']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route element={<SessionGate />}>
            <Route path="/users" element={<UsersPage />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.queryByRole('region', { name: 'User directory' })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('user directory transport contract', () => {
  it('encodes literal search characters without creating additional parameters', async () => {
    fetchMock.mockResolvedValueOnce(page());
    await listUsers({ q: 'a%_\\&status=suspended', status: 'active' }, null);
    expect(lastUrl().searchParams.get('q')).toBe('a%_\\&status=suspended');
    expect(lastUrl().searchParams.getAll('status')).toEqual(['active']);
  });

  it.each([
    {},
    { users: [], next_cursor: 'bad' },
    { users: [], next_cursor: ada.id },
    { users: [{ ...ada, status: 'admin' }], next_cursor: null },
    { users: [{ ...ada, created_at: 'invalid' }], next_cursor: null },
    { users: [{ ...ada, id: '../sessions' }], next_cursor: null },
    { users: [{ ...ada, email: null }], next_cursor: null },
    { users: [ada], next_cursor: grace.id },
  ])('rejects malformed successful data %#', async body => {
    fetchMock.mockResolvedValueOnce(json(body));
    await expect(listUsers({ q: '', status: '' }, null)).rejects.toBeInstanceOf(ApiError);
  });

  it('discards fields outside the consumed account projection', async () => {
    fetchMock.mockResolvedValueOnce(
      json({ users: [{ ...ada, internal: 'unused' }], next_cursor: null }),
    );
    const result = await listUsers({ q: '', status: '' }, null);
    expect(result.users).toEqual([ada]);
  });
});
