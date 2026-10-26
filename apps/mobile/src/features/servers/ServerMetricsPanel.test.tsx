import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root } from 'test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  type ServerIndicator,
} from '@discordia/shared';
import { serverId, session } from '../../../../../packages/shared/src/roles/testFixtures';
import { ServerMetricsPanel } from './ServerMetricsPanel';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('./useVoicePresenceVisibility', () => ({
  useVoicePresenceVisibility: (enabled: boolean) => enabled,
}));
vi.mock('../../components/ui/MotionPressable', () => ({
  MotionPressable: ({ children, ...props }: PropsWithChildren<Record<string, unknown>>) =>
    createElement('Pressable', props, children),
}));
vi.mock('react-native', () => {
  function host(name: string) {
    return function Host({
      children,
      ...props
    }: PropsWithChildren<Record<string, unknown>>) {
      return createElement(name, props, children);
    };
  }
  return {
    View: host('View'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    StyleSheet: { create: (styles: unknown) => styles },
  };
});
let root: Root;
const metric: ServerIndicator = {
  count: 3,
  coverage_started_at: '2026-10-22T12:00:00Z',
  complete: false,
  asOf: '2026-10-24T12:00:00Z',
  daily: [
    { date: '2026-10-22', count: null, complete: false },
    { date: '2026-10-23', count: 3, complete: true },
    { date: '2026-10-24', count: 3, complete: true },
  ],
};
beforeEach(() => setActiveSession(session));
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  clearActiveSession();
});

it('renders native line geometry and exposes daily values while retiring inactive data', async () => {
  const adapter = {
    read: vi.fn().mockResolvedValue({ total_members: metric }),
    observe: vi.fn(),
  };
  root = createRoot({ textComponentTypes: ['Text'] });
  await act(async () =>
    root.render(<ServerMetricsPanel id={serverId} adapter={adapter} active />),
  );
  const chart = root.container.queryAll(
    node => node.type === 'View' && typeof node.props.onLayout === 'function',
  )[0];
  await act(async () =>
    chart.props.onLayout({ nativeEvent: { layout: { width: 300 } } }),
  );
  expect(
    chart.queryAll(node => node.type === 'View' && Array.isArray(node.props.style)),
  ).toHaveLength(3);
  const expand = root.container.queryAll(
    node =>
      node.type === 'Pressable' &&
      node.props.children?.props?.children === 'Ver datos por día (UTC)',
  )[0];
  await act(async () => expand.props.onPress());
  const text = JSON.stringify(root.container.toJSON(), (key, value) =>
    key === 'ref' ? undefined : value,
  );
  expect(text).toContain('Sin datos');
  expect(text).toContain('2026-10-24');
  expect(text).toContain('Cantidad al cierre');
  await act(async () =>
    root.render(<ServerMetricsPanel id={serverId} adapter={adapter} active={false} />),
  );
  expect(
    JSON.stringify(root.container.toJSON(), (key, value) =>
      key === 'ref' ? undefined : value,
    ),
  ).not.toContain('Cantidad al cierre');
});
