import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sessionStore } from '../../lib/auth/session';
import { AdministrationPage } from '../../pages/AdministrationPage';
import { LoginPage } from '../../pages/LoginPage';
import { browserSessionSupport, deferred, json, sessionBody } from '../../test/session';
import { SessionGate } from '../auth/SessionGate';

const targetId = '10000000-0000-4000-8000-000000000abc';
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  browserSessionSupport();
  fetchMock = vi.fn().mockResolvedValueOnce(json({ code: 'invalid_session' }, 401));
  vi.stubGlobal('fetch', fetchMock);
  await sessionStore.start();
  fetchMock.mockReset().mockResolvedValueOnce(json(sessionBody()));
  await sessionStore.signIn('staff@example.test', 'password');
  fetchMock.mockReset();
});
afterEach(() => {
  cleanup();
  sessionStore.invalidate();
  vi.unstubAllGlobals();
});

function application() {
  return render(
    <MemoryRouter>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route element={<SessionGate />}>
          <Route path="/" element={<AdministrationPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

function review(userId = targetId) {
  fireEvent.change(screen.getByLabelText('User ID (UUID)'), {
    target: { value: userId },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Review suspension' }));
}

function confirm() {
  fireEvent.click(screen.getByRole('button', { name: 'Confirm suspension' }));
}

describe('account suspension', () => {
  it('rejects an invalid target before sending anything', () => {
    application();
    review('../sessions');
    expect(screen.getByRole('alert').textContent).toContain('UUID format');
    expect(screen.queryByRole('button', { name: 'Confirm suspension' })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('normalizes and reviews the exact account, and cancel sends no command', () => {
    application();
    review(`  ${targetId.toUpperCase()}  `);
    expect(screen.getByText(targetId).textContent).toBe(targetId);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBe(document.activeElement);
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect((screen.getByLabelText('User ID (UUID)') as HTMLInputElement).value).toBe(
      targetId,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends one bodyless authenticated POST and waits for confirmation before success', async () => {
    const pending = deferred<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    application();
    review();
    confirm();
    confirm();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('status').textContent).toContain('Suspending');
    expect(screen.queryByRole('button', { name: 'Select another account' })).toBeNull();
    expect(
      (screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(url).toMatch(new RegExp(`/api/v1/users/admin/${targetId}/suspensions$`));
    expect(options.method).toBe('POST');
    expect(options.body).toBeUndefined();
    expect(options.headers.get('Authorization')).toBe('Bearer header.payload.signature');
    expect(options.credentials).toBe('omit');
    pending.resolve(new Response(null, { status: 204 }));
    expect(
      await screen.findByRole('button', { name: 'Select another account' }),
    ).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain(`${targetId} is suspended`);
    fireEvent.click(screen.getByRole('button', { name: 'Select another account' }));
    expect((screen.getByLabelText('User ID (UUID)') as HTMLInputElement).value).toBe('');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it.each([
    [401, 'Sign in again'],
    [403, 'do not have permission'],
    [404, 'No account exists'],
    [422, 'UUID format'],
    [503, 'service is unavailable'],
  ])(
    'handles %s without claiming success, renewing or exposing upstream data',
    async (status, message) => {
      fetchMock.mockResolvedValueOnce(
        json({ detail: 'private upstream detail' }, status),
      );
      application();
      review();
      confirm();
      expect((await screen.findByRole('alert')).textContent).toContain(message);
      expect(screen.queryByText(/private upstream/)).toBeNull();
      expect(screen.queryByRole('status')).toBeNull();
      expect(screen.getByText(targetId)).toBeTruthy();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(sessionStore.getSnapshot().status).toBe('authenticated');
    },
  );

  it('requires a deliberate confirmation to retry an uncertain network outcome', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    application();
    review();
    confirm();
    expect((await screen.findByRole('alert')).textContent).toContain(
      'may have succeeded',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    confirm();
    expect(
      await screen.findByRole('button', { name: 'Select another account' }),
    ).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not accept an unexpected successful response as the suspension contract', async () => {
    fetchMock.mockResolvedValueOnce(json({ status: 'suspended' }));
    application();
    review();
    confirm();
    expect((await screen.findByRole('alert')).textContent).toContain(
      'could not be confirmed',
    );
    expect(screen.queryByRole('status')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns to login when renewal rejects an expired session, without replaying the command', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ code: 'invalid_session' }, 401))
      .mockResolvedValueOnce(json({ code: 'invalid_session' }, 401));
    application();
    review();
    confirm();
    expect(await screen.findByRole('heading', { name: 'Staff sign in' })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]![0]).toMatch(/sessions\/refresh$/);
    expect(screen.queryByRole('button', { name: 'Confirm suspension' })).toBeNull();
  });

  it('replays only after Gateway rejects the session and shared renewal succeeds', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ code: 'invalid_session' }, 401))
      .mockResolvedValueOnce(json(sessionBody({ access_token: 'new.token.signature' })))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    application();
    review();
    confirm();
    expect(
      await screen.findByRole('button', { name: 'Select another account' }),
    ).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[2]![1].headers.get('Authorization')).toBe(
      'Bearer new.token.signature',
    );
  });

  it('aborts pending client work when the protected view unmounts', async () => {
    const pending = deferred<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    const view = application();
    review();
    confirm();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const signal = fetchMock.mock.calls[0]![1].signal as AbortSignal;
    view.unmount();
    expect(signal.aborted).toBe(true);
    pending.resolve(new Response(null, { status: 204 }));
  });
});
