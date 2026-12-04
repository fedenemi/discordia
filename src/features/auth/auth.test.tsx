import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sessionStore } from '../../lib/auth/session';
import { AdministrationPage } from '../../pages/AdministrationPage';
import { LoginPage } from '../../pages/LoginPage';
import {
  browserSessionSupport,
  challengeBody,
  deferred,
  json,
  sessionBody,
} from '../../test/session';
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

describe('two-factor staff sign in', () => {
  const totpLabel = '6-digit code from your authenticator app';
  const recoveryLabel = 'Recovery code (each code works only once)';

  async function reachCodeStep() {
    fetchMock.mockResolvedValueOnce(json(challengeBody(), 202));
    application('/login');
    submitLogin();
    return (await screen.findByLabelText(totpLabel)) as HTMLInputElement;
  }
  function verify(field: HTMLInputElement, code: string) {
    fireEvent.change(field, { target: { value: code } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
  }

  it('asks for the app code after the password and then opens the panel', async () => {
    const field = await reachCodeStep();
    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(screen.getByText(/Two-factor authentication is enabled/)).toBeTruthy();
    fetchMock.mockResolvedValueOnce(json(sessionBody(), 201));
    verify(field, '123456');
    expect(await screen.findByRole('heading', { name: 'Administration' })).toBeTruthy();
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body).totp_code).toBe('123456');
  });

  it('explains a wrong code, clears it and allows another attempt', async () => {
    const field = await reachCodeStep();
    fetchMock.mockResolvedValueOnce(json({ code: 'invalid_two_factor_code' }, 401));
    verify(field, '000000');
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        'That code is incorrect or has expired',
      ),
    );
    const retry = screen.getByLabelText(totpLabel) as HTMLInputElement;
    await waitFor(() => expect(retry.disabled).toBe(false));
    expect(retry.value).toBe('');
    fetchMock.mockResolvedValueOnce(json(sessionBody(), 201));
    verify(retry, '123456');
    expect(await screen.findByRole('heading', { name: 'Administration' })).toBeTruthy();
  });

  it('accepts a recovery code in place of the app code', async () => {
    await reachCodeStep();
    fireEvent.click(screen.getByRole('button', { name: 'Use a recovery code' }));
    fetchMock.mockResolvedValueOnce(json(sessionBody(), 201));
    verify(screen.getByLabelText(recoveryLabel) as HTMLInputElement, ' ABCD-EFGH ');
    expect(await screen.findByRole('heading', { name: 'Administration' })).toBeTruthy();
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toEqual({
      challenge: 'first-factor-proof',
      recovery_code: 'ABCD-EFGH',
    });
  });

  it('returns to the password step when the attempts are exhausted', async () => {
    const field = await reachCodeStep();
    fetchMock.mockResolvedValueOnce(json({ code: 'two_factor_attempts_exceeded' }, 429));
    verify(field, '000000');
    expect(await screen.findByLabelText('Password')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Too many incorrect codes');
  });

  it('asks staff to wait when the Gateway limits the attempts', async () => {
    const field = await reachCodeStep();
    fetchMock.mockResolvedValueOnce(json({ message: 'Too many attempts.' }, 429));
    verify(field, '123456');
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('Wait a minute'),
    );
    expect(screen.getByLabelText(totpLabel)).toBeTruthy();
  });

  it('goes back to the password step without sending anything', async () => {
    await reachCodeStep();
    fireEvent.click(screen.getByRole('button', { name: 'Back to sign in' }));
    expect(await screen.findByLabelText('Password')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
