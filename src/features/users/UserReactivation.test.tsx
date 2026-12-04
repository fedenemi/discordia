import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sessionStore } from '../../lib/auth/session';
import { browserSessionSupport, deferred, json, sessionBody } from '../../test/session';
import type { UserSummary } from './directory';
import { UserDirectory } from './UserDirectory';

const grace: UserSummary = {
  id: '10000000-0000-4000-8000-000000000002',
  email: 'grace@example.test',
  name: 'Grace Hopper',
  status: 'suspended',
  created_at: '2026-10-19T12:00:00Z',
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

function page(users: UserSummary[] = [grace]) {
  return json({ users, next_cursor: null });
}
/** Open the directory on one suspended account and review its reactivation. */
async function review() {
  fetchMock.mockResolvedValueOnce(page());
  const view = render(<UserDirectory />, { wrapper: MemoryRouter });
  fireEvent.click(
    await screen.findByRole('button', { name: `Reactivate ${grace.email}` }),
  );
  return view;
}
function confirm() {
  fireEvent.click(screen.getByRole('button', { name: 'Confirm reactivation' }));
}

describe('account reactivation', () => {
  it('reviews the exact suspended account, and cancel sends no command', async () => {
    await review();
    expect(screen.getByText(`${grace.name} — ${grace.email}`)).toBeTruthy();
    expect(
      screen.getByText(grace.id, { selector: '.suspension-step code' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBe(document.activeElement);
    expect(
      (
        screen.getByRole('button', {
          name: `Reactivate ${grace.email}`,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: 'Confirm reactivation' })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sends one bodyless authenticated POST and reloads the directory only after confirmation', async () => {
    const pending = deferred<Response>();
    await review();
    fetchMock
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(page([{ ...grace, status: 'active' }]));
    confirm();
    confirm();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('status').textContent).toContain('Reactivating');
    expect(
      (screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    const [url, options] = fetchMock.mock.calls[1]!;
    expect(url).toMatch(new RegExp(`/api/v1/users/admin/${grace.id}/reactivations$`));
    expect(options.method).toBe('POST');
    expect(options.body).toBeUndefined();
    expect(options.headers.get('Authorization')).toBe('Bearer header.payload.signature');
    expect(options.credentials).toBe('omit');
    pending.resolve(new Response(null, { status: 204 }));
    expect(await screen.findByRole('button', { name: 'Close' })).toBeTruthy();
    expect(screen.getByText(/is active\. The user must sign in again\./)).toBeTruthy();
    await screen.findByRole('button', { name: `Suspend ${grace.email}` });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(new URL(fetchMock.mock.calls[2]![0]).searchParams.has('cursor')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('heading', { name: 'Reactivate a user' })).toBeNull();
    expect(
      (
        screen.getByRole('button', {
          name: `Suspend ${grace.email}`,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it.each([
    [401, 'Sign in again'],
    [403, 'do not have permission to reactivate'],
    [404, 'No account exists'],
    [422, 'UUID format'],
    [503, 'Reactivation was not confirmed'],
  ])(
    'handles %s without claiming success, renewing or exposing upstream data',
    async (status, message) => {
      await review();
      fetchMock.mockResolvedValueOnce(
        json({ detail: 'private upstream detail' }, status),
      );
      confirm();
      expect((await screen.findByRole('alert')).textContent).toContain(message);
      expect(screen.queryByText(/private upstream/)).toBeNull();
      expect(screen.queryByRole('status')).toBeNull();
      expect(screen.getByRole('button', { name: 'Confirm reactivation' })).toBeTruthy();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(sessionStore.getSnapshot().status).toBe('authenticated');
    },
  );

  it('requires a deliberate confirmation to retry an uncertain network outcome', async () => {
    await review();
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    confirm();
    expect((await screen.findByRole('alert')).textContent).toContain(
      'may have succeeded',
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(page([{ ...grace, status: 'active' }]));
    confirm();
    expect(await screen.findByRole('button', { name: 'Close' })).toBeTruthy();
    expect(fetchMock.mock.calls[2]![0]).toContain(`/${grace.id}/reactivations`);
  });

  it('does not accept an unexpected successful response as the reactivation contract', async () => {
    await review();
    fetchMock.mockResolvedValueOnce(json({ status: 'active' }));
    confirm();
    expect((await screen.findByRole('alert')).textContent).toContain(
      'could not be confirmed',
    );
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps confirmed reactivation visible even if refreshing the list fails', async () => {
    await review();
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(json({ detail: 'unavailable' }, 503));
    confirm();
    await screen.findByRole('alert');
    expect(screen.getByRole('status').textContent).toContain('is active');
    expect(screen.queryByRole('button', { name: 'Confirm reactivation' })).toBeNull();
  });

  it('aborts pending client work when the directory unmounts', async () => {
    const pending = deferred<Response>();
    const view = await review();
    fetchMock.mockReturnValueOnce(pending.promise);
    confirm();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const signal = fetchMock.mock.calls[1]![1].signal as AbortSignal;
    view.unmount();
    expect(signal.aborted).toBe(true);
    pending.resolve(new Response(null, { status: 204 }));
  });
});
