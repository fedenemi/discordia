import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sessionStore } from '../../lib/auth/session';
import { AdministrationPage } from '../../pages/AdministrationPage';
import { LoginPage } from '../../pages/LoginPage';
import { browserSessionSupport, deferred, json, sessionBody } from '../../test/session';
import { SessionGate } from './SessionGate';

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(async () => {
  browserSessionSupport();
  fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(json({ code: 'invalid_session' }, 401));
  vi.stubGlobal('fetch', fetchMock);
  await sessionStore.signOut();
  await sessionStore.start();
  fetchMock.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function application(path = '/') {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route element={<SessionGate />}>
          <Route path="/" element={<AdministrationPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

function submitLogin() {
  fireEvent.change(screen.getByLabelText('Email'), {
    target: { value: 'staff@example.test' },
  });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
}

describe('staff routes', () => {
  it('redirects an anonymous protected route to login', async () => {
    application();
    expect(await screen.findByRole('heading', { name: 'Staff sign in' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Administration' })).toBeNull();
  });

  it('waits for session restoration before showing protected content', async () => {
    const pending = deferred<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    const restoring = sessionStore.retry();
    application();
    expect(screen.getByRole('status').textContent).toContain('Checking');
    expect(screen.queryByRole('heading', { name: 'Administration' })).toBeNull();
    pending.resolve(json(sessionBody()));
    await restoring;
    expect(await screen.findByRole('heading', { name: 'Administration' })).toBeTruthy();
  });

  it('logs in staff and returns to login only after confirmed logout', async () => {
    fetchMock
      .mockResolvedValueOnce(json(sessionBody()))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    application();
    submitLogin();
    expect(await screen.findByRole('heading', { name: 'Administration' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Staff sign in' })).toBeTruthy();
  });

  it('shows a human rejection for non-staff and never renders the panel', async () => {
    const body = sessionBody();
    body.identity.is_staff = false;
    fetchMock
      .mockResolvedValueOnce(json(body))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    application('/login');
    submitLogin();
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        'does not have staff access',
      ),
    );
    expect(screen.queryByRole('heading', { name: 'Administration' })).toBeNull();
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('');
  });

  it('keeps the panel and a retry message when logout is not confirmed', async () => {
    fetchMock.mockResolvedValueOnce(json(sessionBody()));
    await sessionStore.signIn('staff@example.test', 'password');
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    application();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        'Logout could not be confirmed',
      ),
    );
    expect(screen.getByRole('heading', { name: 'Administration' })).toBeTruthy();
  });
});
