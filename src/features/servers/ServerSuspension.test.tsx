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

const id = '00000000-0000-4000-8000-000000000010';
const otherId = '00000000-0000-4000-8000-000000000020';
const stamp = '2026-10-21T12:00:00Z';
const row = (suspended = false) => ({
  id,
  name: 'Study Group',
  member_count: 7,
  created_at: stamp,
  suspended_at: suspended ? stamp : null,
});
const page = (suspended = false) => ({ servers: [row(suspended)], next_cursor: null });
const ack = (suspended = true) => ({
  server_id: id,
  suspended,
  access_version: 2,
  acted_at: stamp,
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
async function review(suspended = false) {
  fetchMock.mockResolvedValueOnce(json(page(suspended)));
  const view = application();
  fireEvent.click(
    await screen.findByRole('button', { name: suspended ? 'Reactivate' : 'Suspend' }),
  );
  return view;
}

describe('confirmed server suspension', () => {
  it('reviews the exact target and preserves content; cancel sends nothing', async () => {
    await review();
    const form = screen
      .getByRole('heading', { name: 'Confirm server suspension' })
      .closest('form')!;
    expect(within(form).getByText('Study Group')).toBeTruthy();
    expect(within(form).getByText(id)).toBeTruthy();
    expect(form.textContent).toContain(
      'Channels, roles and memberships will be preserved',
    );
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(
      screen.queryByRole('heading', { name: 'Confirm server suspension' }),
    ).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Active')).toBeTruthy();
  });

  it.each([false, true])(
    'confirms the requested transition from suspended=%s and refreshes state',
    async suspended => {
      await review(suspended);
      if (!suspended)
        fireEvent.change(screen.getByLabelText('Reason (optional)'), {
          target: { value: '  Review  ' },
        });
      else expect(screen.queryByLabelText('Reason (optional)')).toBeNull();
      fetchMock
        .mockResolvedValueOnce(json(ack(!suspended)))
        .mockResolvedValueOnce(json(page(!suspended)));
      fireEvent.click(
        screen.getByRole('button', {
          name: suspended ? 'Confirm reactivation' : 'Confirm suspension',
        }),
      );
      await screen.findByText(suspended ? 'Active' : 'Suspended');
      expect(screen.getByText(/: (suspension|reactivation) confirmed\./)).toBeTruthy();
      expect(fetchMock.mock.calls[1]![0]).toContain(`/v1/servers/${id}/suspension`);
      const options = fetchMock.mock.calls[1]![1];
      expect(options.method).toBe(suspended ? 'DELETE' : 'POST');
      expect(options.body).toBe(suspended ? undefined : '{"reason":"Review"}');
      expect(options.headers.get('Authorization')).toBe(
        'Bearer header.payload.signature',
      );
    },
  );

  it('locks pending controls, prevents duplicates and keeps other rows unchanged', async () => {
    fetchMock.mockResolvedValueOnce(
      json({
        servers: [row(), { ...row(), id: otherId, name: 'Other' }],
        next_cursor: otherId,
      }),
    );
    application();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Suspend' }))[0]!);
    const pending = deferred<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    const confirm = screen.getByRole('button', { name: 'Confirm suspension' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    for (const name of ['Search', 'Cancel', 'Confirm suspension', 'Previous', 'Next'])
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(
        true,
      );
    for (const button of screen.getAllByRole('button', { name: 'Suspend' }))
      expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(
      (screen.getByLabelText('Reason (optional)') as HTMLInputElement).disabled,
    ).toBe(true);
    expect((screen.getByLabelText('Name starts with') as HTMLInputElement).disabled).toBe(
      true,
    );
    expect(screen.getAllByText('Active')).toHaveLength(2);
    fetchMock.mockResolvedValueOnce(
      json({
        servers: [row(true), { ...row(), id: otherId, name: 'Other' }],
        next_cursor: otherId,
      }),
    );
    pending.resolve(json(ack()));
    await screen.findByText('Suspended');
    expect(screen.getByText('Active')).toBeTruthy();
  });

  it.each([401, 403, 404, 422, 503])(
    'shows safe %s errors without mutation replay or false success',
    async status => {
      await review();
      fetchMock.mockResolvedValueOnce(json({ detail: 'private upstream body' }, status));
      fireEvent.click(screen.getByRole('button', { name: 'Confirm suspension' }));
      await screen.findByRole('alert');
      expect(screen.queryByText('private upstream body')).toBeNull();
      expect(screen.queryByText(/: suspension confirmed\./)).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(sessionStore.getSnapshot().status).toBe('authenticated');
      expect(screen.getByText('Active')).toBeTruthy();
    },
  );

  it.each(['network', 'malformed'])(
    'refreshes status after an uncertain %s result without repeating the mutation',
    async failure => {
      await review();
      if (failure === 'network')
        fetchMock.mockRejectedValueOnce(new TypeError('network'));
      else fetchMock.mockResolvedValueOnce(json({ ...ack(), server_id: otherId }));
      fireEvent.click(screen.getByRole('button', { name: 'Confirm suspension' }));
      expect((await screen.findByRole('alert')).textContent).toContain(
        'may have succeeded',
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
      fetchMock.mockResolvedValueOnce(json(page(true)));
      fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
      await screen.findByText('Suspended');
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(fetchMock.mock.calls[2]![1].method).toBeUndefined();
      expect(screen.queryByRole('button', { name: 'Confirm suspension' })).toBeNull();
    },
  );

  it('requires another explicit confirmation to retry an uncertain outcome', async () => {
    await review();
    fetchMock.mockRejectedValueOnce(new TypeError('network'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm suspension' }));
    await screen.findByRole('alert');
    fetchMock.mockResolvedValueOnce(json(ack())).mockResolvedValueOnce(json(page(true)));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm suspension' }));
    await screen.findByText('Suspended');
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('retains confirmed command feedback when the directory refresh fails', async () => {
    await review();
    fetchMock.mockResolvedValueOnce(json(ack())).mockResolvedValueOnce(json({}, 503));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm suspension' }));
    await screen.findByRole('alert');
    expect(screen.getByText(/: suspension confirmed\./)).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('aborts pending commands and ignores late success after unmount', async () => {
    const view = await review();
    const pending = deferred<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm suspension' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const signal = fetchMock.mock.calls[1]![1].signal;
    view.unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => pending.resolve(json(ack())));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps search and page two while refreshing the committed state', async () => {
    fetchMock.mockResolvedValueOnce(json(page()));
    application();
    await screen.findByText('Study Group');
    fetchMock.mockResolvedValueOnce(json({ ...page(), next_cursor: id }));
    fireEvent.change(screen.getByLabelText('Name starts with'), {
      target: { value: 'Study' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    fetchMock.mockResolvedValueOnce(json(page()));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Suspend' }));
    fetchMock.mockResolvedValueOnce(json(ack())).mockResolvedValueOnce(json(page(true)));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm suspension' }));
    await screen.findByText('Suspended');
    const url = new URL(fetchMock.mock.calls.at(-1)![0]);
    expect(url.searchParams.get('q')).toBe('Study');
    expect(url.searchParams.get('cursor')).toBe(id);
    expect(screen.getByText('Page 2')).toBeTruthy();
  });

  it('uses shared renewal only for a Gateway-rejected invalid session', async () => {
    await review();
    fetchMock
      .mockResolvedValueOnce(json({ code: 'invalid_session' }, 401))
      .mockResolvedValueOnce(json(sessionBody()))
      .mockResolvedValueOnce(json(ack()))
      .mockResolvedValueOnce(json(page(true)));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm suspension' }));
    await screen.findByText('Suspended');
    expect(fetchMock.mock.calls[2]![0]).toContain('/sessions/refresh');
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('leaves the protected screen after a second invalid-session rejection', async () => {
    await review();
    fetchMock
      .mockResolvedValueOnce(json({ code: 'invalid_session' }, 401))
      .mockResolvedValueOnce(json(sessionBody()))
      .mockResolvedValueOnce(json({ code: 'invalid_session' }, 401));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm suspension' }));
    await screen.findByRole('heading', { name: 'Staff sign in' });
    expect(screen.queryByRole('table')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
