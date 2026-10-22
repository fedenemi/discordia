import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sessionStore } from '../../lib/auth/session';
import { LoginPage } from '../../pages/LoginPage';
import { browserSessionSupport, deferred, json, sessionBody } from '../../test/session';
import { SessionGate } from '../auth/SessionGate';
import type { UserSummary } from './directory';
import { reactivateUser } from './reactivation';
import { UserReactivation } from './UserReactivation';

const user: UserSummary = {
  id: '10000000-0000-4000-8000-000000000abc',
  email: 'ada@example.test',
  name: 'Ada Lovelace',
  status: 'suspended',
  created_at: '2026-10-19T12:00:00Z',
};
let fetchMock: ReturnType<typeof vi.fn>;
const onClose = vi.fn();
const onReactivated = vi.fn();

beforeEach(async () => {
  browserSessionSupport();
  fetchMock = vi.fn().mockResolvedValueOnce(json({ code: 'invalid_session' }, 401));
  vi.stubGlobal('fetch', fetchMock);
  await sessionStore.start();
  fetchMock.mockReset().mockResolvedValueOnce(json(sessionBody()));
  await sessionStore.signIn('staff@example.test', 'password');
  fetchMock.mockReset();
  onClose.mockReset();
  onReactivated.mockReset();
});
afterEach(() => {
  cleanup();
  sessionStore.invalidate();
  vi.unstubAllGlobals();
});

function application() {
  return render(
    <MemoryRouter initialEntries={['/users']}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route element={<SessionGate />}>
          <Route
            path="/users"
            element={
              <UserReactivation
                user={user}
                onClose={onClose}
                onReactivated={onReactivated}
              />
            }
          />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

function confirm() {
  fireEvent.click(screen.getByRole('button', { name: 'Confirm reactivation' }));
}

describe('account reactivation', () => {
  it('reviews the fixed identity and fresh-login consequence; cancel sends nothing', () => {
    application();
    expect(screen.getByText(`${user.name} — ${user.email}`)).toBeTruthy();
    expect(screen.getByText(user.id)).toBeTruthy();
    expect(screen.getByText(/Previous sessions stay invalid/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBe(document.activeElement);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends one bodyless authenticated command and waits for acknowledgement', async () => {
    const pending = deferred<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    application();
    confirm();
    confirm();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('status').textContent).toContain('Reactivating');
    expect(onReactivated).not.toHaveBeenCalled();
    expect(
      (screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(url).toContain(`/api/v1/users/admin/${user.id}/reactivations`);
    expect(options.method).toBe('POST');
    expect(options.body).toBeUndefined();
    expect(options.headers.get('Authorization')).toBe('Bearer header.payload.signature');
    expect(options.credentials).toBe('omit');
    pending.resolve(new Response(null, { status: 204 }));
    await screen.findByRole('button', { name: 'Back to users' });
    expect(screen.getByRole('status').textContent).toContain('is active');
    expect(screen.getByRole('status').textContent).toContain(
      'previous sessions remain invalid',
    );
    expect(onReactivated).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Back to users' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it.each([
    [401, 'Sign in again'],
    [403, 'do not have permission'],
    [404, 'No account exists'],
    [422, 'account ID is invalid'],
    [503, 'service is unavailable'],
  ])('handles %s safely without renewal or automatic retry', async (status, message) => {
    fetchMock.mockResolvedValueOnce(json({ detail: 'private upstream' }, status));
    application();
    confirm();
    expect((await screen.findByRole('alert')).textContent).toContain(message);
    expect(screen.queryByText(/private upstream/)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sessionStore.getSnapshot().status).toBe('authenticated');
    expect(onReactivated).not.toHaveBeenCalled();
    expect(screen.getByText(user.id)).toBeTruthy();
  });

  it('requires deliberate confirmation after an uncertain network failure', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    application();
    confirm();
    expect((await screen.findByRole('alert')).textContent).toContain(
      'may have succeeded',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onReactivated).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    confirm();
    await screen.findByRole('button', { name: 'Back to users' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onReactivated).toHaveBeenCalledOnce();
  });

  it.each([{ status: 'active' }, null])(
    'rejects an unexpected successful body %j',
    async body => {
      fetchMock.mockResolvedValueOnce(json(body));
      application();
      confirm();
      expect((await screen.findByRole('alert')).textContent).toContain(
        'could not be confirmed',
      );
      expect(screen.queryByRole('status')).toBeNull();
      expect(onReactivated).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it('returns to login when the shared renewal rejects the session', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ code: 'invalid_session' }, 401))
      .mockResolvedValueOnce(json({ code: 'invalid_session' }, 401));
    application();
    confirm();
    await screen.findByRole('heading', { name: 'Staff sign in' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]![0]).toMatch(/sessions\/refresh$/);
    expect(onReactivated).not.toHaveBeenCalled();
  });

  it('uses shared renewal and replays once after Gateway rejects the session', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ code: 'invalid_session' }, 401))
      .mockResolvedValueOnce(json(sessionBody({ access_token: 'new.token.signature' })))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    application();
    confirm();
    await screen.findByRole('button', { name: 'Back to users' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[2]![1].headers.get('Authorization')).toBe(
      'Bearer new.token.signature',
    );
    expect(onReactivated).toHaveBeenCalledOnce();
  });

  it('aborts on unmount and ignores even a late success', async () => {
    const pending = deferred<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    const view = application();
    confirm();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    view.unmount();
    expect(fetchMock.mock.calls[0]![1].signal.aborted).toBe(true);
    await act(async () => pending.resolve(new Response(null, { status: 204 })));
    expect(onReactivated).not.toHaveBeenCalled();
  });

  it('rejects an unsafe target before building the Gateway path', async () => {
    await expect(reactivateUser('../sessions')).rejects.toMatchObject({
      code: 'invalid_user_id',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
