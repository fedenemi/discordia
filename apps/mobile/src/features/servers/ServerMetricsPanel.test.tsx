import { act } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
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
import { shareServerMetrics } from '../../core/mobileServerMetricsExport';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('./useVoicePresenceVisibility', () => ({
  useVoicePresenceVisibility: (enabled: boolean) => enabled,
}));
vi.mock('../../core/mobileServerMetricsExport', () => ({
  shareServerMetrics: vi.fn(async (_, context) => {
    context.beginHandoff();
  }),
}));
vi.mock('react-native', async () => ({
  ...(await import('../../../tests/nativePresentation')).nativePresentation,
  findNodeHandle: () => 89,
}));
const id = '00000000-0000-4000-8000-000000000089';
const roots: Root[] = [];
function text(node: TestInstance): string {
  return node.children
    .map(child => (typeof child === 'string' ? child : text(child)))
    .join(' ');
}
function button(root: TestInstance, label: string) {
  const node = root
    .queryAll(node => node.type === 'Pressable')
    .find(node => text(node) === label);
  if (!node) throw new Error('Missing button: ' + label);
  return node;
}
async function press(root: TestInstance, label: string) {
  await act(async () => {
    const target = button(root, label);
    if (!target.props.disabled) target.props.onPress();
  });
}
function values(period: MetricPeriod) {
  const metric = {
    count: 1,
    complete: true,
    coverage_started_at: '2025-01-01T00:00:00Z',
    asOf: new Date().toISOString(),
    daily: Array.from(
      {
        length:
          (Date.parse(period.endDate) - Date.parse(period.startDate)) / 86400000 + 1,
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
  vi.mocked(shareServerMetrics).mockClear();
  setActiveSession({
    accessToken: 'test-only',
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2099-01-01T00:00:00Z',
    sessionExpiresAt: '2099-01-01T00:00:00Z',
    identity: { userId: 'user', sessionId: 'session', isStaff: false },
  });
});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  clearActiveSession();
});
async function show() {
  const read = vi
    .fn<ServerMetricsAdapter['read']>()
    .mockImplementation(async (_, __, period) => values(period));
  const adapter = { read, observe: vi.fn() };
  const rendered = createRoot({ textComponentTypes: ['Text'] });
  roots.push(rendered);
  await act(async () =>
    rendered.render(<ServerMetricsPanel id={id} adapter={adapter} active />),
  );
  read.mockClear();
  return { read, adapter, rendered, root: rendered.container };
}
it('confirms applied UTC dates, ignores date drafts, and shares only after explicit consent', async () => {
  const h = await show();
  await act(async () =>
    h.root
      .queryAll(node => node.type === 'TextInput')[0]
      .props.onChangeText('2026-01-01'),
  );
  await press(h.root, 'Exportar CSV');
  expect(h.read).not.toHaveBeenCalled();
  expect(text(h.root)).toContain(metricPreset(7).startDate);
  const headers = h.root.queryAll(
    node => node.type === 'Text' && node.props.accessibilityRole === 'header',
  );
  expect(headers.some(node => text(node) === 'Confirmar exportación')).toBe(true);
  await press(h.root, 'Confirmar exportación');
  expect(shareServerMetrics).toHaveBeenCalledOnce();
  expect(
    h.read.mock.calls.every(call => call[2].startDate === metricPreset(7).startDate),
  ).toBe(true);
  expect(text(h.root)).not.toContain('Confirmar exportación');
  expect(text(h.root)).not.toMatch(/guardado|enviado correctamente/i);
});
it('cancels consent without reading and exposes disabled state when the section is inactive', async () => {
  const h = await show();
  await press(h.root, 'Exportar CSV');
  await press(h.root, 'Cancelar exportación');
  expect(h.read).not.toHaveBeenCalled();
  await act(async () =>
    h.rendered.render(<ServerMetricsPanel id={id} adapter={h.adapter} active={false} />),
  );
  expect(button(h.root, 'Exportar CSV').props.accessibilityState.disabled).toBe(true);
});
it('announces preparation, prevents duplicate submit, and offers retry without a partial attachment', async () => {
  const h = await show();
  let fail!: (reason: Error) => void;
  h.read.mockImplementation(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  await press(h.root, 'Exportar CSV');
  await press(h.root, 'Confirmar exportación');
  expect(button(h.root, 'Confirmar exportación').props.accessibilityState.disabled).toBe(
    true,
  );
  expect(
    h.root
      .queryAll(
        node => node.type === 'Text' && node.props.accessibilityLiveRegion === 'polite',
      )
      .map(text),
  ).toContain('Preparando CSV…');
  await act(async () => fail(new Error('offline')));
  expect(shareServerMetrics).not.toHaveBeenCalled();
  expect(
    h.root
      .queryAll(node => node.type === 'Text' && node.props.accessibilityRole === 'alert')
      .map(text)
      .join(),
  ).toContain('No pudimos exportar');
  h.read.mockImplementation(async (_, __, period) => values(period));
  await press(h.root, 'Reintentar exportación');
  expect(shareServerMetrics).toHaveBeenCalledOnce();
});
it('withdraws export controls after a fresh permission denial', async () => {
  const h = await show();
  await press(h.root, 'Exportar CSV');
  h.read.mockRejectedValue(new ServerMetricError('denied'));
  await press(h.root, 'Confirmar exportación');
  expect(text(h.root)).toContain('Ya no tenés acceso');
  expect(
    h.root
      .queryAll(node => node.type === 'Pressable')
      .some(node => text(node) === 'Exportar CSV'),
  ).toBe(false);
  expect(shareServerMetrics).not.toHaveBeenCalled();
});
