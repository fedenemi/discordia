import {
  act,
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
import { ServersPage } from '../../pages/ServersPage';
import { LoginPage } from '../../pages/LoginPage';
import { browserSessionSupport, deferred, json, sessionBody } from '../../test/session';
import { SessionGate } from '../auth/SessionGate';

const firstId = '00000000-0000-4000-8000-000000000010';
const secondId = '00000000-0000-4000-8000-000000000020';
const row = (name = 'Discordia', id = firstId) => ({
  id,
  name,
  member_count: 7,
  created_at: '2026-10-19T01:00:00+02:00',
  suspended_at: null,
});
const page = (name = 'Discordia', next: string | null = null, id = firstId) => ({
  servers: [row(name, id)],
  next_cursor: next,
});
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
    <MemoryRouter initialEntries={['/servers']}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route element={<SessionGate />}>
          <Route path="/servers" element={<ServersPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}
function search(q: string) {
  fireEvent.change(screen.getByLabelText('Name starts with'), { target: { value: q } });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
}
function lastUrl() {
  return new URL(fetchMock.mock.calls.at(-1)![0]);
}

describe('staff server directory', () => {
  it('shows loading, real metadata, UTC dates and only the admin endpoint', async () => {
    const pending = deferred<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    application();
    expect(screen.getByRole('status').textContent).toContain('Loading');
    expect(
      (screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    pending.resolve(json(page('<script>name</script>')));
    expect(await screen.findByText('<script>name</script>')).toBeTruthy();
    expect(within(screen.getByRole('table')).getByText('7')).toBeTruthy();
    expect(screen.getByText('2026-10-18')).toBeTruthy();
    expect(lastUrl().pathname).toBe('/api/v1/servers/admin');
    expect(lastUrl().searchParams.get('limit')).toBe('20');
    expect(fetchMock.mock.calls[0]![1].headers.get('Authorization')).toBe(
      'Bearer header.payload.signature',
    );
    expect(
      screen.getByRole('link', { name: 'Servers' }).getAttribute('aria-current'),
    ).toBe('page');
  });

  it('pages forward and back and starts a new literal prefix search at page one', async () => {
    fetchMock
      .mockResolvedValueOnce(json(page('First', firstId)))
      .mockResolvedValueOnce(json(page('Second', null, secondId)))
      .mockResolvedValueOnce(json(page('First', firstId)))
      .mockResolvedValueOnce(json(page('Filtered')));
    application();
    await screen.findByText('First');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText('Second');
    expect(lastUrl().searchParams.get('cursor')).toBe(firstId);
    expect(screen.getByText('Page 2')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    await screen.findByText('First');
    expect(lastUrl().searchParams.has('cursor')).toBe(false);
    search('  Dis%_\\ &  ');
    await screen.findByText('Filtered');
    expect(lastUrl().searchParams.get('q')).toBe('Dis%_\\ &');
    expect(lastUrl().searchParams.has('cursor')).toBe(false);
    expect(screen.getByText('Page 1')).toBeTruthy();
  });

  it('resets paging when a search changes on page two', async () => {
    fetchMock
      .mockResolvedValueOnce(json(page('First', firstId)))
      .mockResolvedValueOnce(json(page('Second')))
      .mockResolvedValueOnce(json(page('New search')));
    application();
    await screen.findByText('First');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText('Second');
    search('new');
    await screen.findByText('New search');
    expect(lastUrl().searchParams.has('cursor')).toBe(false);
    expect(screen.getByText('Page 1')).toBeTruthy();
  });

  it('does not search while typing and ignores superseded or unmounted reads', async () => {
    const old = deferred<Response>();
    const latest = deferred<Response>();
    fetchMock.mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise);
    const view = application();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText('Name starts with'), {
      target: { value: 'new' },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls[0]![1].signal.aborted).toBe(true);
    latest.resolve(json(page('New')));
    await screen.findByText('New');
    await act(async () => {
      old.resolve(json(page('Old')));
    });
    expect(screen.queryByText('Old')).toBeNull();
    fetchMock.mockReturnValueOnce(deferred<Response>().promise);
    search('last');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(screen.queryByText('New')).toBeNull();
    view.unmount();
    expect(fetchMock.mock.calls.at(-1)![1].signal.aborted).toBe(true);
  });

  it('distinguishes an empty platform from an empty search and clears filters', async () => {
    fetchMock.mockImplementation(async () => json({ servers: [], next_cursor: null }));
    application();
    await screen.findByText('No servers to display.');
    search('missing');
    await screen.findByText('No servers match this name prefix.');
    search('');
    await screen.findByText('No servers to display.');
    expect(lastUrl().searchParams.get('q')).toBe('');
  });

  it('restarts an invalid cursor while retaining the applied search', async () => {
    fetchMock
      .mockResolvedValueOnce(json(page('All')))
      .mockResolvedValueOnce(json(page('Match', firstId)))
      .mockResolvedValueOnce(json({ detail: 'private upstream text' }, 422))
      .mockResolvedValueOnce(json(page('Restarted')));
    application();
    await screen.findByText('All');
    search('ma');
    await screen.findByText('Match');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Back to first page' }));
    await screen.findByText('Restarted');
    expect(lastUrl().searchParams.get('q')).toBe('ma');
    expect(lastUrl().searchParams.has('cursor')).toBe(false);
  });

  it.each([503, 403])(
    'handles %s safely without renewing or erasing the session',
    async status => {
      fetchMock.mockResolvedValueOnce(json({ detail: 'private upstream text' }, status));
      application();
      await screen.findByRole('alert');
      expect(screen.queryByText('private upstream text')).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(sessionStore.getSnapshot().status).toBe('authenticated');
      if (status === 503) {
        fetchMock.mockResolvedValueOnce(json(page('Recovered')));
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        await screen.findByText('Recovered');
      } else expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    },
  );

  it('offers retry after a network failure', async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce(json(page('Recovered')));
    application();
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await screen.findByText('Recovered');
  });

  it('renews once after invalid_session and renders the replayed directory', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ code: 'invalid_session' }, 401))
      .mockResolvedValueOnce(json(sessionBody()))
      .mockResolvedValueOnce(json(page('Renewed')));
    application();
    await screen.findByText('Renewed');
    expect(fetchMock.mock.calls[1]![0]).toContain('/sessions/refresh');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('returns to login after a second invalid-session rejection', async () => {
    fetchMock
      .mockResolvedValueOnce(json({ code: 'invalid_session' }, 401))
      .mockResolvedValueOnce(json(sessionBody()))
      .mockResolvedValueOnce(json({ code: 'invalid_session' }, 401));
    application();
    expect(await screen.findByRole('heading', { name: 'Staff sign in' })).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('never loads the list for an anonymous or non-staff session', async () => {
    const body = sessionBody();
    body.identity.is_staff = false;
    fetchMock
      .mockResolvedValueOnce(json(body))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    await sessionStore.signIn('member@example.test', 'password');
    fetchMock.mockReset();
    application();
    await screen.findByRole('heading', { name: 'Staff sign in' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    { servers: [row()], next_cursor: 'bad' },
    { servers: [{ ...row(), member_count: -1 }], next_cursor: null },
    { servers: [{ ...row(), member_count: '7' }], next_cursor: null },
    { servers: [{ ...row(), created_at: '2026' }], next_cursor: null },
    { servers: [{ ...row(), id: 'bad' }], next_cursor: null },
    { servers: [{ ...row(), suspended_at: '2026-10-21' }], next_cursor: null },
    { servers: [{ ...row(), suspended_at: false }], next_cursor: null },
    { servers: [{ ...row(), suspended_at: undefined }], next_cursor: null },
    { servers: [], next_cursor: firstId },
    { servers: [row()], next_cursor: secondId },
  ])('rejects malformed directory data instead of displaying it', async body => {
    fetchMock.mockResolvedValueOnce(json(body));
    application();
    expect((await screen.findByRole('alert')).textContent).toContain(
      'unexpected response',
    );
    expect(screen.queryByRole('table')).toBeNull();
  });
});
