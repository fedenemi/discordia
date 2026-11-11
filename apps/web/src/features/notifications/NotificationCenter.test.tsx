import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { NotificationCenter } from './NotificationCenter';
const model = () => ({
  items: [],
  loading: false,
  error: null,
  hasMore: false,
  refresh: vi.fn(),
  loadMore: vi.fn(),
});

it('distinguishes confirmed empty history from failures and filtered continuation', () => {
  const value = model();
  const view = render(<NotificationCenter model={value} onOpen={vi.fn()} />);
  expect(
    screen.getByText('No tenés notificaciones recientes.'),
  ).toBeInTheDocument();
  view.rerender(
    <NotificationCenter
      model={{ ...value, error: 'unavailable' }}
      onOpen={vi.fn()}
    />,
  );
  expect(
    screen.queryByText('No tenés notificaciones recientes.'),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(value.refresh).toHaveBeenCalledOnce();
  view.rerender(
    <NotificationCenter model={{ ...value, hasMore: true }} onOpen={vi.fn()} />,
  );
  expect(
    screen.queryByText('No tenés notificaciones recientes.'),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Ver más antiguas' }));
  expect(value.loadMore).toHaveBeenCalledOnce();
});

it('opens each correct conversation and disables pagination during a pending read', () => {
  const open = vi.fn();
  const item = {
    kind: 'mention' as const,
    id: 'm',
    serverId: 's',
    channelId: 'c',
    sequence: '7',
    createdAt: '2026-11-09T12:00:00Z',
  };
  const value = { ...model(), items: [item], hasMore: true };
  const view = render(<NotificationCenter model={value} onOpen={open} />);
  fireEvent.click(screen.getByRole('button', { name: 'Abrir mención' }));
  expect(open).toHaveBeenCalledWith(item);
  view.rerender(
    <NotificationCenter model={{ ...value, loading: true }} onOpen={open} />,
  );
  expect(
    screen.getByRole('button', { name: 'Ver más antiguas' }),
  ).toBeDisabled();
});
