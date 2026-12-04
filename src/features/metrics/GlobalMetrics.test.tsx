import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sessionStore } from '../../lib/auth/session';
import { MetricsPage } from '../../pages/MetricsPage';
import { browserSessionSupport, deferred, json, sessionBody } from '../../test/session';
import { SessionGate } from '../auth/SessionGate';
import { GlobalMetrics } from './GlobalMetrics';
import { datadogDashboardLink, rangeError, readEmbed, utcToday } from './metrics';

let fetchMock: ReturnType<typeof vi.fn>;
function metricBody(
  input: string,
  count: number | null = 42,
  extra: Record<string, unknown> = {},
) {
  const url = new URL(input);
  return {
    start_date: url.searchParams.get('start_date'),
    end_date: url.searchParams.get('end_date'),
    count,
    as_of: new Date().toISOString(),
    coverage_started_at: null,
    complete: true,
    ...extra,
  };
}
function defaultFetch(input: string) {
  return Promise.resolve(
    input.includes('datadog-embed') ? json({ enabled: false }) : json(metricBody(input)),
  );
}
function validEmbed() {
  const ts = Math.floor(Date.now() / 1000);
  return {
    enabled: true,
    url: `https://p.datadoghq.com/sb/secure-embed/test?token=${'a'.repeat(64)}&nonce=${'b'.repeat(32)}&ts=${ts}`,
    expires_at: new Date((ts + 1800) * 1000).toISOString(),
  };
}
beforeEach(async () => {
  browserSessionSupport();
  fetchMock = vi.fn().mockResolvedValueOnce(json(sessionBody()));
  vi.stubGlobal('fetch', fetchMock);
  await sessionStore.signIn('staff@example.test', 'test-only-password');
  fetchMock.mockImplementation(defaultFetch);
});
afterEach(() => {
  cleanup();
  sessionStore.invalidate();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('accepts only the fixed local emulator URL in development builds', async () => {
  const embed = validEmbed();
  embed.url = embed.url.replace(
    'https://p.datadoghq.com/sb/secure-embed/test',
    'http://127.0.0.1:18007/dash/local',
  );
  fetchMock.mockImplementation(() => Promise.resolve(json(embed)));
  vi.stubEnv('DEV', true);
  expect((await readEmbed()).enabled).toBe(true);
  vi.stubEnv('DEV', false);
  await expect(readEmbed()).rejects.toThrow();
  vi.stubEnv('DEV', true);
  embed.url = embed.url.replace(':18007', ':9999');
  await expect(readEmbed()).rejects.toThrow();
});

describe('global metrics', () => {
  it('reads all owners through the shared authenticated client and keeps optional graphs independent', async () => {
    render(<GlobalMetrics />);
    await screen.findByText('Datadog graphs are not configured.');
    const calls = fetchMock.mock.calls.slice(1);
    expect(calls).toHaveLength(4);
    for (const [input, options] of calls) {
      expect(new URL(input).pathname).toMatch(/^\/api\/v1\//);
      expect(options.headers.get('Authorization')).toBe(
        'Bearer header.payload.signature',
      );
      expect(options.credentials).toBe('omit');
    }
    expect(
      within(screen.getByRole('region', { name: 'Active users' })).getByText('42'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    await screen.findAllByText('42');
    expect(
      fetchMock.mock.calls.filter(([input]) => input.includes('datadog-embed')),
    ).toHaveLength(1);
    for (const [input] of fetchMock.mock.calls.slice(-3)) {
      expect(new URL(input).searchParams.get('start_date')).toBe(utcToday());
      expect(new URL(input).searchParams.get('end_date')).toBe(utcToday());
    }
  });

  it('aborts previous periods, hides old counts and ignores late responses', async () => {
    const late = deferred<Response>();
    const pending: { input: string; signal: AbortSignal }[] = [];
    fetchMock.mockImplementation((input, options) => {
      if (input.includes('datadog-embed'))
        return Promise.resolve(json({ enabled: false }));
      pending.push({ input, signal: options.signal });
      return late.promise;
    });
    render(<GlobalMetrics />);
    await screen.findByText('Datadog graphs are not configured.');
    fetchMock.mockImplementation(input => Promise.resolve(json(metricBody(input, 9))));
    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    await screen.findAllByText('9');
    expect(pending.every(item => item.signal.aborted)).toBe(true);
    await act(async () => {
      late.resolve(json(metricBody(pending[0]!.input, 999)));
    });
    expect(screen.queryByText('999')).toBeNull();
    expect(screen.getAllByText('9')).toHaveLength(3);
  });

  it('keeps successful cards visible and retries only the failed owner without renewing on 403', async () => {
    fetchMock.mockImplementation(input =>
      input.includes('/messages/') ? Promise.resolve(json({}, 403)) : defaultFetch(input),
    );
    render(<GlobalMetrics />);
    await screen.findByText('Staff access is required.');
    expect(screen.getAllByText('42')).toHaveLength(2);
    expect(fetchMock.mock.calls.some(([input]) => input.includes('/refresh'))).toBe(
      false,
    );
    const previous = fetchMock.mock.calls.length;
    fetchMock.mockImplementation(input => Promise.resolve(json(metricBody(input, 0))));
    fireEvent.click(screen.getByRole('button', { name: 'Retry messages sent' }));
    await screen.findByText('No activity in this period.');
    expect(fetchMock.mock.calls.length).toBe(previous + 1);
  });

  it('shows partial coverage and rejects malformed success instead of inventing counts', async () => {
    fetchMock.mockImplementation(input => {
      if (input.includes('/users/admin/metrics?'))
        return Promise.resolve(
          json(
            metricBody(input, 3, {
              complete: false,
              coverage_started_at: new Date(Date.now() - 3600_000).toISOString(),
            }),
          ),
        );
      if (input.includes('/messages/'))
        return Promise.resolve(json(metricBody(input, -1)));
      return defaultFetch(input);
    });
    render(<GlobalMetrics />);
    await screen.findByText(/Partial data/);
    await screen.findByText('This metric is temporarily unavailable.');
    expect(
      within(screen.getByRole('region', { name: 'Active users' })).getByText('3'),
    ).toBeTruthy();
    expect(screen.queryByText('-1')).toBeNull();
  });

  it('validates custom inclusive dates before sending requests', async () => {
    render(<GlobalMetrics />);
    await screen.findByText('Datadog graphs are not configured.');
    const previous = fetchMock.mock.calls.length;
    fireEvent.change(screen.getByLabelText('Start date (UTC)'), {
      target: { value: '2026-01-01' },
    });
    fireEvent.change(screen.getByLabelText('End date (UTC)'), {
      target: { value: '2026-04-01' },
    });
    fireEvent.submit(screen.getByRole('form', { name: 'Metric period' }));
    expect(await screen.findByText('Choose at most 90 inclusive UTC days.')).toBeTruthy();
    expect(fetchMock.mock.calls.length).toBe(previous);
    expect(rangeError({ start: '2026-02-30', end: '2026-03-01' })).toBeTruthy();
    expect(rangeError({ start: '2026-03-02', end: '2026-03-01' })).toBeTruthy();
  });

  it('loads a validated secure iframe, refreshes its grant, and removes it on session loss', async () => {
    fetchMock.mockImplementation(input =>
      input.includes('/sessions/refresh')
        ? Promise.resolve(json(sessionBody()))
        : input.includes('datadog-embed')
          ? Promise.resolve(json(validEmbed()))
          : defaultFetch(input),
    );
    render(
      <MemoryRouter initialEntries={['/metrics']}>
        <Routes>
          <Route element={<SessionGate />}>
            <Route path="/metrics" element={<MetricsPage />} />
          </Route>
          <Route path="/login" element={<p>Staff login</p>} />
        </Routes>
      </MemoryRouter>,
    );
    const iframe = await screen.findByTitle('Datadog daily platform usage');
    expect(iframe.getAttribute('referrerpolicy')).toBe('no-referrer');
    const previous = fetchMock.mock.calls.filter(([input]) =>
      input.includes('datadog-embed'),
    ).length;
    fireEvent.click(screen.getByRole('button', { name: 'Reload graphs' }));
    await screen.findByTitle('Datadog daily platform usage');
    expect(
      fetchMock.mock.calls.filter(([input]) => input.includes('datadog-embed')),
    ).toHaveLength(previous + 1);
    act(() => sessionStore.invalidate());
    await screen.findByText('Staff login');
    expect(screen.queryByTitle('Datadog daily platform usage')).toBeNull();
  });

  it('rejects untrusted and credential-bearing graph destinations', async () => {
    const query = new URL(validEmbed().url).search;
    for (const url of [
      'https://malicious.test/sb/secure-embed/test',
      'javascript:alert(1)',
      'https://key@p.datadoghq.com/sb/secure-embed/test',
      'https://app.datadoghq.com/dash/shared/test',
      'https://p.datadoghq.com/dash/shared/test',
      'https://p.datadoghq.com:8443/sb/secure-embed/test',
      'http://p.datadoghq.com/sb/secure-embed/test',
    ]) {
      fetchMock.mockResolvedValueOnce(json({ ...validEmbed(), url: url + query }));
      await expect(readEmbed()).rejects.toMatchObject({ code: 'invalid_response' });
    }
  });

  it('offers the Datadog link beside an unavailable embed and hides it when unset', async () => {
    const dashboard =
      'https://app.datadoghq.com/dashboard/abc-def-ghi/platform-usage?tpl_var_env=production';
    vi.stubEnv('VITE_DATADOG_DASHBOARD_URL', dashboard);
    fetchMock.mockImplementation(input =>
      input.includes('datadog-embed')
        ? Promise.resolve(json({}, 503))
        : defaultFetch(input),
    );
    render(<GlobalMetrics />);
    await screen.findByText('Datadog graphs are temporarily unavailable.');
    const link = screen.getByRole('link', { name: 'Open in Datadog' });
    expect(link.getAttribute('href')).toBe(dashboard);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    cleanup();
    vi.stubEnv('VITE_DATADOG_DASHBOARD_URL', '');
    fetchMock.mockImplementation(defaultFetch);
    render(<GlobalMetrics />);
    await screen.findByText('Datadog graphs are not configured.');
    expect(screen.queryByRole('link', { name: 'Open in Datadog' })).toBeNull();
  });

  it('accepts only HTTPS dashboard pages on Datadog app hosts for the link', () => {
    expect(
      datadogDashboardLink(' https://us5.datadoghq.com/dashboard/abc-def-ghi/usage '),
    ).toBe('https://us5.datadoghq.com/dashboard/abc-def-ghi/usage');
    for (const value of [
      '   ',
      'not a url',
      'javascript:alert(1)',
      'http://app.datadoghq.com/dashboard/abc-def-ghi',
      'https://malicious.test/dashboard/abc-def-ghi',
      'https://app.datadoghq.com.malicious.test/dashboard/abc-def-ghi',
      'https://p.datadoghq.com/sb/secure-embed/test',
      'https://app.datadoghq.com/monitors/manage',
      'https://key@app.datadoghq.com/dashboard/abc-def-ghi',
      'https://app.datadoghq.com:8443/dashboard/abc-def-ghi',
      'https://app.datadoghq.com/dashboard/abc-def-ghi#widget',
    ])
      expect(datadogDashboardLink(value)).toBeNull();
  });
});
