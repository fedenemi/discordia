import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  type ServerIndicator,
} from '@discordia/shared';
import {
  serverId,
  session,
} from '../../../../../packages/shared/src/roles/testFixtures';
import { ServerMetricsPanel } from './ServerMetricsPanel';

const metric: ServerIndicator = {
  count: 98,
  coverage_started_at: '2026-10-22T12:00:00Z',
  complete: false,
  asOf: '2026-10-24T12:00:00Z',
  daily: [
    { date: '2026-10-21', count: null, complete: false },
    { date: '2026-10-22', count: 100, complete: false },
    { date: '2026-10-23', count: 103, complete: true },
    { date: '2026-10-24', count: 98, complete: true },
  ],
};
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

it('shows a membership line and exact accessible values without summing daily stocks', async () => {
  const adapter = {
    read: vi.fn().mockResolvedValue({ total_members: metric }),
    observe: vi.fn(),
  };
  const view = render(
    <ServerMetricsPanel id={serverId} adapter={adapter} active />,
  );
  const card = screen.getByRole('region', { name: 'Evolución de miembros' });
  await waitFor(() =>
    expect(within(card).getByText('98', { selector: 'strong' })).toBeTruthy(),
  );
  expect(card.querySelectorAll('svg ellipse')).toHaveLength(3);
  expect(card.querySelectorAll('svg line')).toHaveLength(3);
  fireEvent.click(within(card).getByText('Ver datos por día (UTC)'));
  expect(
    within(card).getByRole('row', { name: /2026-10-21 Sin datos/ }),
  ).toBeTruthy();
  expect(
    within(card).getByRole('row', { name: /2026-10-23 103 Completa/ }),
  ).toBeTruthy();
  view.rerender(
    <ServerMetricsPanel id={serverId} adapter={adapter} active={false} />,
  );
  expect(within(card).queryByText('98')).toBeNull();
});

it('explains old-server compatibility and keeps a flat membership line visible', async () => {
  const read = vi.fn().mockResolvedValue({});
  render(
    <ServerMetricsPanel
      id={serverId}
      adapter={{ read, observe: vi.fn() }}
      active
    />,
  );
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(
    screen.getByText('El gráfico de miembros todavía no está disponible.'),
  ).toBeTruthy();
  read.mockResolvedValue({
    total_members: {
      ...metric,
      count: 0,
      daily: metric.daily.map((day) => ({ ...day, count: 0 })),
    },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Actualizar miembros' }));
  const card = screen.getByRole('region', { name: 'Evolución de miembros' });
  await waitFor(() =>
    expect(card.querySelectorAll('svg ellipse')).toHaveLength(4),
  );
  expect(
    within(card).queryByText('No hubo actividad en este período.'),
  ).toBeNull();
});
