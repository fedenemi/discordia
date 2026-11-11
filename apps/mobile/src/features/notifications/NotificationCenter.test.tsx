import { act, createElement } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';
import type { NotificationHistoryModel } from '@discordia/shared';
import { NotificationCenter } from './NotificationCenter';
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('react-native', async () => {
  const { nativePresentation } = await import('../../../tests/nativePresentation');
  return nativePresentation;
});
const model = () => ({
  items: [],
  loading: false,
  error: null,
  hasMore: false,
  refresh: vi.fn(),
  loadMore: vi.fn(),
});

it('shows real empty history and keeps continuation and errors distinct', async () => {
  const value = model();
  const root = createRoot({ textComponentTypes: ['Text'] });
  const render = async (next: NotificationHistoryModel) =>
    act(async () =>
      root.render(createElement(NotificationCenter, { model: next, onOpen: vi.fn() })),
    );
  const empty = () =>
    root.container.queryAll(
      node => node.props.children === 'No tenés notificaciones recientes.',
    );
  const button = (label: string) =>
    root.container.queryAll(node => node.props.accessibilityLabel === label)[0];
  await render(value);
  expect(empty().length).toBeGreaterThan(0);
  await render({ ...value, error: 'unavailable' });
  expect(empty()).toEqual([]);
  await act(async () => button('Reintentar').props.onPress());
  expect(value.refresh).toHaveBeenCalledTimes(1);
  await render({ ...value, hasMore: true });
  await act(async () => button('Ver más antiguas').props.onPress());
  expect(value.loadMore).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});

it('opens the supplied conversation metadata with accessible native controls', async () => {
  const open = vi.fn();
  const item = {
    kind: 'direct' as const,
    id: 'd',
    conversationId: 'conversation',
    authorId: 'author',
    sequence: '1',
    createdAt: '2026-11-09T12:00:00Z',
  };
  const root = createRoot({ textComponentTypes: ['Text'] });
  await act(async () =>
    root.render(
      <NotificationCenter model={{ ...model(), items: [item] }} onOpen={open} />,
    ),
  );
  const button = root.container.queryAll(
    node => node.props.accessibilityLabel === 'Abrir mensaje directo',
  )[0];
  await act(async () => button.props.onPress());
  expect(open).toHaveBeenCalledWith(item);
  await act(async () => root.unmount());
});
