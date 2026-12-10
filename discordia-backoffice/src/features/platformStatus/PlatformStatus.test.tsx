import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PlatformStatus } from './PlatformStatus';
import { apiRequest } from '../../lib/api/client';
import { ApiError } from '../../lib/api/http';
import { captureLiveGateway } from '../../test/live';
import { platformServices } from './contract';

vi.mock('../../lib/api/client', () => ({ apiRequest: vi.fn() }));
const request = vi.mocked(apiRequest);
const services = platformServices.map(id => ({ id, name: id }));
const empty = {
  status: 'operational',
  active_count: 0,
  incidents: [],
  next_cursor: null,
  services,
};
const incident = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  title: 'Delay',
  description: 'Investigating',
  kind: 'degraded',
  services: ['communications'],
  created_at: '2026-11-11T12:00:00Z',
  resolved_at: null,
};
beforeEach(() => {
  request.mockReset();
});
afterEach(cleanup);

async function review() {
  await screen.findByLabelText('Title');
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Delay' } });
  fireEvent.change(screen.getByLabelText('Description'), {
    target: { value: 'Investigating' },
  });
  fireEvent.click(screen.getByLabelText('communications'));
  fireEvent.click(screen.getByRole('button', { name: 'Review publication' }));
}

it('requires confirmation and cancellation sends no publication', async () => {
  request.mockResolvedValue(empty);
  render(<PlatformStatus />);
  await review();
  expect(request).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('group', { name: 'Confirm publication' })).toBeNull();
  expect(request).toHaveBeenCalledOnce();
});

it('retains the same publication ID after an uncertain save and shows the current status by itself', async () => {
  const bodies: string[] = [];
  request.mockImplementation(async (_path, options) => {
    if (options?.method !== 'POST') return empty;
    bodies.push(String(options.body));
    if (bodies.length === 1) throw new ApiError(0, 'connection_failed');
    return {
      ...JSON.parse(String(options.body)),
      created_at: incident.created_at,
      resolved_at: null,
    };
  });
  render(<PlatformStatus />);
  await review();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm publication' }));
  await screen.findByRole('alert');
  expect(screen.queryByRole('button', { name: 'Refresh status' })).toBeNull();
  await screen.findByRole('heading', { name: 'Current status: operational' });
  await waitFor(() =>
    expect(request.mock.calls.filter(call => call[1]?.method !== 'POST')).toHaveLength(2),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Retry same publication' }));
  await screen.findByText(
    'Incident published. Clients update on their next status read.',
  );
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toBe(bodies[0]);
});

it('confirms resolution and distinguishes a saved command from a failed list refresh', async () => {
  let reads = 0;
  request.mockImplementation(async (_path, options) => {
    if (options?.method === 'POST')
      return { ...incident, resolved_at: '2026-11-11T13:00:00Z' };
    if (++reads > 1) return { ...empty, status: 'broken-response' };
    return { ...empty, status: 'degraded', active_count: 1, incidents: [incident] };
  });
  render(<PlatformStatus />);
  fireEvent.click(await screen.findByRole('button', { name: 'Resolve Delay' }));
  expect(request).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm resolution' }));
  await screen.findByText('Incident resolved. Clients update on their next status read.');
  await screen.findByText('Status unavailable.');
  expect(request.mock.calls.filter(call => call[1]?.method === 'POST')).toHaveLength(1);
});

it('does not display upstream errors and does not retry forbidden commands', async () => {
  request.mockImplementation(async (_path, options) => {
    if (options?.method === 'POST') throw new ApiError(403, 'private_backend_detail');
    return empty;
  });
  render(<PlatformStatus />);
  await review();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm publication' }));
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toBe(
      'Current staff permission is required.',
    ),
  );
  expect(screen.queryByText('private_backend_detail')).toBeNull();
  expect(request.mock.calls.filter(call => call[1]?.method === 'POST')).toHaveLength(1);
});

it('shows a safe unavailable state after an HTTP read failure', async () => {
  let fail!: (reason: unknown) => void;
  const pending = new Promise<unknown>((_resolve, reject) => {
    fail = reject;
  });
  request.mockReturnValue(pending);
  render(<PlatformStatus />);
  await act(async () => {
    fail(new ApiError(503, 'private_backend_detail'));
  });
  await screen.findByText('Status unavailable.');
  expect(screen.queryByText('private_backend_detail')).toBeNull();
  expect(screen.queryByText('Current status: operational')).toBeNull();
});

it('reads again when another staff session changes the status and offers retry only on failure', async () => {
  const live = captureLiveGateway();
  request.mockResolvedValueOnce(empty).mockResolvedValueOnce({
    ...empty,
    status: 'degraded',
    active_count: 1,
    incidents: [incident],
  });
  render(<PlatformStatus />);
  await screen.findByRole('heading', { name: 'Current status: operational' });
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  act(() => live.emit('platform.status.changed'));
  await screen.findByRole('heading', { name: 'Current status: degraded' });
  expect(request).toHaveBeenCalledTimes(2);

  request
    .mockRejectedValueOnce(new ApiError(503, 'unavailable'))
    .mockResolvedValue(empty);
  act(() => live.resync());
  await screen.findByText('Status unavailable.');
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await screen.findByRole('heading', { name: 'Current status: operational' });
});
