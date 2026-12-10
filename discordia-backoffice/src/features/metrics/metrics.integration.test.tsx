/** Real owner/Gateway/Vite contract acceptance, with an in-memory cookie transport.
 * This models cookie/origin delivery for Node; it is not a browser/CORS or visual test.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { sessionStore } from '../../lib/auth/session';
import { browserSessionSupport } from '../../test/session';
import { GlobalMetrics } from './GlobalMetrics';
import { readEmbed } from './metrics';

const enabled = process.env.RUN_GLOBAL_METRICS_INTEGRATION === '1';
const nativeFetch = globalThis.fetch;
let cookie = '';
let failMessages = false;

describe.skipIf(!enabled)('Metrics page against real Gateway and owners', () => {
  afterAll(async () => {
    cleanup();
    await sessionStore.signOut();
    vi.unstubAllGlobals();
  });

  it('renders exact counts, changes UTC periods, retries a partial outage and preserves staff sessions', async () => {
    browserSessionSupport();
    vi.stubGlobal('fetch', async (input: string, options: RequestInit = {}) => {
      const url = new URL(input);
      if (failMessages && url.pathname === '/api/v1/messages/admin/metrics') {
        throw new TypeError('Simulated unavailable owner');
      }
      const headers = new Headers(options.headers);
      headers.set('Origin', 'http://localhost:5173');
      if (options.credentials === 'include' && cookie) headers.set('Cookie', cookie);
      const response = await nativeFetch(input, { ...options, headers });
      if (options.credentials === 'include') {
        for (const value of response.headers.getSetCookie()) {
          cookie = value.split(';')[0] ?? '';
        }
      }
      return response;
    });
    await sessionStore.start();
    await sessionStore.signIn('staff-metrics@example.com', 'Metrics test password 123');
    expect({
      status: sessionStore.getSnapshot().status,
      error: sessionStore.getSnapshot().error,
    }).toEqual({ status: 'authenticated', error: null });
    expect(await readEmbed()).toEqual({ enabled: false });
    render(<GlobalMetrics />);
    await screen.findByText('Datadog graphs are not configured.');
    const users = screen.getByRole('region', { name: 'Active users' });
    const servers = screen.getByRole('region', { name: 'Servers created' });
    const messages = screen.getByRole('region', { name: 'Messages sent' });
    await within(users).findByText('4');
    await within(servers).findByText('2');
    await within(messages).findByText('2');
    expect(screen.getAllByText(/Partial data/)).toHaveLength(2);
    const start = screen.getByLabelText('Start date (UTC)');
    start.focus();
    expect(document.activeElement).toBe(start);
    fireEvent.change(start, { target: { value: '2025-01-01' } });
    fireEvent.change(screen.getByLabelText('End date (UTC)'), {
      target: { value: '2025-01-02' },
    });
    fireEvent.submit(screen.getByRole('form', { name: 'Metric period' }));
    await screen.findAllByText('Unavailable');
    await waitFor(() =>
      expect(screen.getAllByText('No tracking data for this period.')).toHaveLength(2),
    );
    expect(
      await within(screen.getByRole('region', { name: 'Servers created' })).findByText(
        '0',
      ),
    ).toBeTruthy();
    failMessages = true;
    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    await screen.findByText('This metric is temporarily unavailable.');
    expect(
      await within(screen.getByRole('region', { name: 'Active users' })).findByText('4'),
    ).toBeTruthy();
    expect(
      await within(screen.getByRole('region', { name: 'Servers created' })).findByText(
        '2',
      ),
    ).toBeTruthy();
    failMessages = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry messages sent' }));
    await within(screen.getByRole('region', { name: 'Messages sent' })).findByText('2');
    expect(sessionStore.getSnapshot().status).toBe('authenticated');
    fireEvent.click(screen.getByRole('button', { name: 'Reload graphs' }));
    await screen.findByText('Datadog graphs are not configured.');
  }, 30_000);
});
