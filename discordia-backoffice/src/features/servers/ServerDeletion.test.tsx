import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import { sessionStore } from '../../lib/auth/session';
import { browserSessionSupport, deferred, json, sessionBody } from '../../test/session';
import { SessionGate } from '../auth/SessionGate';
import { ServerDirectory } from './ServerDirectory';
import { ServerDeletion } from './ServerDeletion';
import { deleteServer } from './deletion';

const server = {
  id: '00000000-0000-4000-8000-000000000010',
  name: 'Study Group',
  memberCount: 1,
  createdAt: '2026-10-21T00:00:00Z',
  suspendedAt: null,
};
const eventId = '00000000-0000-4000-8000-000000000020';
const response = (status = 'pending') => ({
  server_id: server.id,
  deletion_event_id: eventId,
  access_version: 2,
  status,
  requested_at: '2026-10-21T00:00:00Z',
  completed_at: status === 'completed' ? '2026-10-21T00:01:00Z' : null,
});
const directoryPage = {
  servers: [
    {
      id: server.id,
      name: server.name,
      member_count: 1,
      created_at: server.createdAt,
      suspended_at: null,
    },
  ],
  next_cursor: null,
};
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

function confirm(name = server.name) {
  fireEvent.change(screen.getByLabelText('Type the exact server name to confirm'), {
    target: { value: name },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm deletion' }));
}
function panel() {
  return render(
    <ServerDeletion server={server} onAccepted={vi.fn()} onClose={vi.fn()} />,
  );
}

describe('confirmed server deletion', () => {
  it('requires exact case, cancels without a request and locks a double submission', async () => {
    const close = vi.fn();
    const pending = deferred<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    render(<ServerDeletion server={server} onAccepted={vi.fn()} onClose={close} />);
    confirm('study group');
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(close).toHaveBeenCalledOnce();
    confirm('  Study Group  ');
    fireEvent.submit(
      screen.getByRole('button', { name: 'Confirm deletion' }).closest('form')!,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(
      (screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    pending.resolve(json(response(), 202));
    await screen.findByText('Server inaccessible; cleanup pending.');
    expect(fetchMock.mock.calls[0]![1].body).toBe(
      JSON.stringify({ confirm_server_name: server.name }),
    );
    expect(fetchMock.mock.calls[0]![1].method).toBe('DELETE');
  });

  it('checks only on request, preserves accepted status on failure and shows completion', async () => {
    const accepted = vi.fn();
    fetchMock
      .mockResolvedValueOnce(json(response(), 202))
      .mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce(json(response('completed'), 202));
    render(<ServerDeletion server={server} onAccepted={accepted} onClose={vi.fn()} />);
    confirm();
    await screen.findByText('Server inaccessible; cleanup pending.');
    expect(fetchMock).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Check deletion status' }));
    await screen.findByRole('alert');
    expect(screen.getByText('Server inaccessible; cleanup pending.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Check deletion status' }));
    await screen.findByText('Server permanently deleted. Cleanup is complete.');
    expect(accepted).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Check deletion status' })).toBeNull();
  });

  it('does not accept a different operation during a status check', async () => {
    fetchMock
      .mockResolvedValueOnce(json(response(), 202))
      .mockResolvedValueOnce(
        json({ ...response('completed'), deletion_event_id: server.id }, 202),
      );
    panel();
    confirm();
    fireEvent.click(await screen.findByRole('button', { name: 'Check deletion status' }));
    await screen.findByRole('alert');
    expect(
      screen.queryByText('Server permanently deleted. Cleanup is complete.'),
    ).toBeNull();
    expect(screen.getByText('Server inaccessible; cleanup pending.')).toBeTruthy();
  });

  it('requires fresh confirmation after an uncertain outcome and never retries itself', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('private failure'));
    panel();
    confirm();
    expect((await screen.findByRole('alert')).textContent).toContain(
      'may have succeeded',
    );
    expect(
      (screen.getByLabelText('Type the exact server name to confirm') as HTMLInputElement)
        .value,
    ).toBe('');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Check deletion status' })).toBeNull();
  });

  it.each([401, 403, 404, 409, 422, 503])(
    'handles %s without displaying private bodies or replaying it',
    async status => {
      fetchMock.mockResolvedValueOnce(json({ detail: 'private upstream body' }, status));
      panel();
      confirm();
      await screen.findByRole('alert');
      expect(screen.queryByText('private upstream body')).toBeNull();
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(screen.queryByRole('button', { name: 'Check deletion status' })).toBeNull();
    },
  );

  it('renews only after invalid_session and clears access after a second rejection', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ code: 'invalid_session' }, 401))
      .mockResolvedValueOnce(json(sessionBody()))
      .mockResolvedValueOnce(json(response(), 202));
    panel();
    confirm();
    await screen.findByText('Server inaccessible; cleanup pending.');
    expect(fetchMock.mock.calls[1]![0]).toContain('/sessions/refresh');
    cleanup();
    fetchMock
      .mockReset()
      .mockResolvedValueOnce(json({ code: 'invalid_session' }, 401))
      .mockResolvedValueOnce(json(sessionBody()))
      .mockResolvedValueOnce(json({ code: 'invalid_session' }, 401));
    panel();
    confirm();
    await screen.findByRole('alert');
    expect(sessionStore.getSnapshot().status).toBe('anonymous');
  });

  it('aborts on unmount and ignores a late successful result', async () => {
    const pending = deferred<Response>();
    const accepted = vi.fn();
    fetchMock.mockReturnValueOnce(pending.promise);
    const view = render(
      <ServerDeletion server={server} onAccepted={accepted} onClose={vi.fn()} />,
    );
    confirm();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    view.unmount();
    expect(fetchMock.mock.calls[0]![1].signal.aborted).toBe(true);
    await act(async () => pending.resolve(json(response(), 202)));
    expect(accepted).not.toHaveBeenCalled();
  });

  it('refreshes page one with the applied prefix while retaining the operation', async () => {
    fetchMock.mockImplementation(async (_url, options) =>
      options.method === 'DELETE' ? json(response(), 202) : json(directoryPage),
    );
    render(<ServerDirectory />, { wrapper: MemoryRouter });
    await screen.findByRole('button', { name: 'Delete Study Group' });
    fireEvent.change(screen.getByLabelText('Name starts with'), {
      target: { value: 'Study' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Study Group' }));
    confirm();
    await screen.findByText('Server inaccessible; cleanup pending.');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    const last = new URL(fetchMock.mock.calls.at(-1)![0]);
    expect(last.searchParams.get('q')).toBe('Study');
    expect(last.searchParams.has('cursor')).toBe(false);
    expect(screen.getByText('Page 1')).toBeTruthy();
  });

  it('keeps the reviewed target fixed while a new search completes', async () => {
    fetchMock
      .mockResolvedValueOnce(json(directoryPage))
      .mockResolvedValueOnce(
        json({
          servers: [{ ...directoryPage.servers[0], id: eventId, name: 'Other' }],
          next_cursor: null,
        }),
      )
      .mockResolvedValueOnce(json(response(), 202))
      .mockResolvedValueOnce(json({ servers: [], next_cursor: null }));
    render(<ServerDirectory />, { wrapper: MemoryRouter });
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Study Group' }));
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await screen.findByRole('button', { name: 'Delete Other' });
    expect(
      (screen.getByRole('button', { name: 'Delete Other' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    confirm();
    await screen.findByText('Server inaccessible; cleanup pending.');
    expect(fetchMock.mock.calls[2]![0]).toContain(server.id);
  });

  it('keeps the latest search if it changes while deletion is in flight', async () => {
    const pending = deferred<Response>();
    fetchMock.mockImplementation(async (_url, options) =>
      options.method === 'DELETE' ? pending.promise : json(directoryPage),
    );
    render(<ServerDirectory />, { wrapper: MemoryRouter });
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Study Group' }));
    confirm();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    fireEvent.change(screen.getByLabelText('Name starts with'), {
      target: { value: 'Latest' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    pending.resolve(json(response(), 202));
    await screen.findByText('Server inaccessible; cleanup pending.');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    expect(new URL(fetchMock.mock.calls.at(-1)![0]).searchParams.get('q')).toBe('Latest');
  });

  it.each(['anonymous', 'denied'] as const)(
    'does not expose deletion to %s sessions',
    async status => {
      sessionStore.invalidate();
      if (status === 'denied') {
        const body = sessionBody();
        body.identity.is_staff = false;
        fetchMock
          .mockResolvedValueOnce(json(body))
          .mockResolvedValueOnce(new Response(null, { status: 204 }));
        await sessionStore.signIn('member@example.test', 'password');
      }
      fetchMock.mockReset();
      render(
        <MemoryRouter initialEntries={['/servers']}>
          <Routes>
            <Route path="/login" element={<p>Login required</p>} />
            <Route element={<SessionGate />}>
              <Route path="/servers" element={<ServerDirectory />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      );
      await screen.findByText('Login required');
      expect(fetchMock).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: /Delete/ })).toBeNull();
    },
  );
});

describe('deletion response validation', () => {
  it.each([
    null,
    {},
    { ...response(), server_id: eventId },
    { ...response(), deletion_event_id: 'bad' },
    { ...response(), status: 'unknown' },
    { ...response(), status: 'completed' },
    { ...response(), completed_at: '2026-10-21T00:01:00Z' },
    { ...response(), access_version: 0 },
    { ...response(), requested_at: '2026' },
    { ...response('completed'), completed_at: '2020-01-01T00:00:00Z' },
  ])('rejects malformed operations', async body => {
    fetchMock.mockResolvedValueOnce(json(body, 202));
    await expect(deleteServer(server.id, server.name)).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });
});
