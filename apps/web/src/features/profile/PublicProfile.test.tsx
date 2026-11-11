import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PublicProfile } from './PublicProfile';

const model = () => ({
  status: 'ready' as const,
  profile: {
    userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    displayName: 'Ada',
    avatarUrl: 'https://images.test/ada.png',
    description: 'Public biography',
    email: 'private@example.test',
    activityPreference: 'invisible',
    registeredAt: 'private-registration',
    messages: ['private-message'],
  },
  servers: [
    {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      name: 'Shared community',
      iconUrl: null,
    },
  ],
  serversLoading: false,
  serversError: null,
  hasMore: false,
  refresh: vi.fn(),
  retryServers: vi.fn(),
  loadMore: vi.fn(),
});

it('shows public identity, biography, effective state and common communities without private data', () => {
  const view = render(
    <PublicProfile
      model={model()}
      onClose={vi.fn()}
      presenceStatus="do_not_disturb"
    />,
  );
  expect(view.container.querySelector('img')).toHaveAttribute(
    'src',
    'https://images.test/ada.png',
  );
  for (const text of [
    'Ada',
    'Public biography',
    'No molestar',
    'Shared community',
  ])
    expect(screen.getByText(text)).toBeInTheDocument();
  for (const text of [
    'private@example.test',
    'invisible',
    'private-registration',
    'private-message',
  ])
    expect(screen.queryByText(text)).not.toBeInTheDocument();
});

it('distinguishes unavailable targets, transient errors, empty common lists and common read errors', () => {
  const value = model();
  const view = render(
    <PublicProfile
      model={{ ...value, status: 'unavailable', profile: null, servers: [] }}
      onClose={vi.fn()}
    />,
  );
  expect(screen.getByText('Perfil no disponible.')).toBeInTheDocument();
  expect(screen.queryByText('Ada')).not.toBeInTheDocument();
  view.rerender(
    <PublicProfile
      model={{ ...value, status: 'error', profile: null, servers: [] }}
      onClose={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  expect(value.refresh).toHaveBeenCalledOnce();
  view.rerender(
    <PublicProfile model={{ ...value, servers: [] }} onClose={vi.fn()} />,
  );
  expect(screen.getByText('No comparten servidores.')).toBeInTheDocument();
  expect(screen.getByText('Estado no disponible')).toBeInTheDocument();
  view.rerender(
    <PublicProfile
      model={{ ...value, servers: [], serversError: 'unavailable' }}
      onClose={vi.fn()}
    />,
  );
  expect(
    screen.queryByText('No comparten servidores.'),
  ).not.toBeInTheDocument();
  fireEvent.click(
    screen.getByRole('button', { name: 'Reintentar servidores' }),
  );
  expect(value.retryServers).toHaveBeenCalledOnce();
});

it('preserves readable long text and binds close/finite continuation controls', () => {
  const value = model(),
    close = vi.fn();
  render(
    <PublicProfile
      model={{
        ...value,
        profile: { ...value.profile, description: '😀'.repeat(500) },
        hasMore: true,
      }}
      onClose={close}
      presenceStatus="offline"
    />,
  );
  expect(screen.getByText('😀'.repeat(500))).toBeInTheDocument();
  expect(screen.getByText('Desconectado')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Ver más servidores' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar perfil' }));
  expect(value.loadMore).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});
