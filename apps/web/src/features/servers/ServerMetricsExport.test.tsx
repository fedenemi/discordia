import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  metricPreset,
  ServerMetricError,
  setActiveSession,
  type MetricPeriod,
  type ServerMetricsAdapter,
} from '@discordia/shared';
import { ServerMetricsPanel } from './ServerMetricsPanel';
import { downloadServerMetrics } from '../../core/webServerMetricsExport';

vi.mock('../../core/useNavigationVisibility', () => ({
  useNavigationVisibility: () => true,
}));
vi.mock('../../core/webServerMetricsExport', () => ({
  downloadServerMetrics: vi.fn(async (_, context) => {
    context.beginHandoff();
  }),
}));
const id = '00000000-0000-4000-8000-000000000089';
function values(period: MetricPeriod) {
  const metric = {
    count: 1,
    complete: true,
    coverage_started_at: '2025-01-01T00:00:00Z',
    asOf: new Date().toISOString(),
    daily: Array.from(
      {
        length:
          (Date.parse(period.endDate) - Date.parse(period.startDate)) /
            86400000 +
          1,
      },
      (_, i) => ({
        date: new Date(Date.parse(period.startDate) + i * 86400000)
          .toISOString()
          .slice(0, 10),
        count: 1,
        complete: true,
      }),
    ),
  };
  return { new_members: metric, active_members: metric, messages_sent: metric };
}
beforeEach(() => {
  vi.mocked(downloadServerMetrics).mockClear();
  setActiveSession({
    accessToken: 'test-only',
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2099-01-01T00:00:00Z',
    sessionExpiresAt: '2099-01-01T00:00:00Z',
    identity: { userId: 'user', sessionId: 'session', isStaff: false },
  });
});
afterEach(() => {
  cleanup();
  clearActiveSession();
});
async function show() {
  const read = vi
    .fn<ServerMetricsAdapter['read']>()
    .mockImplementation(async (_, __, period) => values(period));
  const adapter = { read, observe: vi.fn() };
  const rendered = render(
    <ServerMetricsPanel id={id} adapter={adapter} active />,
  );
  await waitFor(() =>
    expect(screen.queryByText(/^Cargando nuevos/)).toBeNull(),
  );
  read.mockClear();
  return { read, ...rendered };
}
const press = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }));
it('confirms the applied dates, ignores unapplied drafts, and returns keyboard focus', async () => {
  const h = await show();
  fireEvent.change(screen.getByLabelText('Desde (UTC)'), {
    target: { value: '2026-01-01' },
  });
  fireEvent.change(screen.getByLabelText('Hasta (UTC)'), {
    target: { value: '2026-01-02' },
  });
  press('Exportar CSV');
  expect(h.read).not.toHaveBeenCalled();
  expect(screen.getByRole('heading', { name: 'Confirmar exportación' })).toBe(
    document.activeElement,
  );
  expect(
    screen.getByRole('region', { name: 'Confirmar exportación' }).textContent,
  ).toContain(metricPreset(7).startDate);
  press('Confirmar exportación');
  await waitFor(() => expect(downloadServerMetrics).toHaveBeenCalledTimes(1));
  expect(
    h.read.mock.calls.every(
      (call) => call[2].startDate === metricPreset(7).startDate,
    ),
  ).toBe(true);
  await waitFor(() =>
    expect(
      screen.queryByRole('region', { name: 'Confirmar exportación' }),
    ).toBeNull(),
  );
  expect(screen.getByRole('button', { name: 'Exportar CSV' })).toBe(
    document.activeElement,
  );
});
it('cancels consent without fetching, and disables export while its section is inactive', async () => {
  const h = await show();
  press('Exportar CSV');
  press('Cancelar exportación');
  expect(h.read).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Exportar CSV' })).toBe(
    document.activeElement,
  );
  h.rerender(
    <ServerMetricsPanel
      id={id}
      adapter={{ read: h.read, observe: vi.fn() }}
      active={false}
    />,
  );
  expect(
    (screen.getByRole('button', { name: 'Exportar CSV' }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
});
it('shows pending/error/retry without a partial download and removes export on denied access', async () => {
  const h = await show();
  let fail!: (reason: Error) => void;
  h.read.mockImplementation(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  press('Exportar CSV');
  press('Confirmar exportación');
  expect(screen.getByRole('status').textContent).toBe('Preparando CSV…');
  expect(
    (
      screen.getByRole('button', {
        name: 'Confirmar exportación',
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  await act(async () => fail(new Error('offline')));
  expect(screen.getByRole('alert').textContent).toContain(
    'No pudimos exportar',
  );
  expect(downloadServerMetrics).not.toHaveBeenCalled();
  h.read.mockRejectedValue(new ServerMetricError('denied'));
  press('Reintentar exportación');
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Exportar CSV' })).toBeNull(),
  );
  expect(screen.getByRole('alert').textContent).toContain('Ya no tenés acceso');
});
