import type { PlatformSnapshot } from '@discordia/shared';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
  AppState: {},
  StyleSheet: { create: (s: unknown) => s },
}));
vi.mock('react-native-reanimated', () => ({ default: {} }));
vi.mock('../../design/icons', () => ({}));
vi.mock('../../design/primitives', () => ({}));
vi.mock('../../design/text', () => ({}));
vi.mock('../../design/theme', () => ({}));
vi.mock('../../platform/useForeground', () => ({}));

const { summarizeStatus } = await import('./StatusBanner');

const base: PlatformSnapshot = {
  status: 'degraded',
  active_count: 1,
  next_cursor: null,
  services: [],
  incidents: [
    {
      id: '11111111-1111-1111-1111-111111111111',
      title: 'Mensajes demorados',
      description: 'Detalle',
      kind: 'degraded',
      services: ['communications'],
      created_at: '2026-11-17T10:00:00Z',
      resolved_at: null,
    },
  ],
};

describe('status summary', () => {
  it('names the first incident and counts the rest', () => {
    expect(summarizeStatus(base)).toBe('Servicio degradado: Mensajes demorados');
    expect(summarizeStatus({ ...base, active_count: 3 })).toBe(
      'Servicio degradado: Mensajes demorados (+2 más)',
    );
  });

  it('labels maintenance and tolerates a page without incidents', () => {
    expect(
      summarizeStatus({ ...base, status: 'maintenance', incidents: [], active_count: 2 }),
    ).toBe('Mantenimiento en curso');
  });
});
