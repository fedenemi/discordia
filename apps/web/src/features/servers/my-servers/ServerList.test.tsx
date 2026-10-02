// apps/web/src/features/servers/my-servers/ServerList.test.tsx
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  mockServersAdapter,
  type ServersAdapter,
  type UnreadAdapter,
} from '@discordia/shared';
import { ServerList } from './ServerList';

afterEach(cleanup);

function show(
  adapter: ServersAdapter = mockServersAdapter,
  unreadAdapter?: UnreadAdapter,
) {
  const create = vi.fn();
  const open = vi.fn();
  render(
    <ServerList
      adapter={adapter}
      unreadAdapter={unreadAdapter}
      create={create}
      open={open}
    />,
  );
  return { create, open };
}

describe('ServerList', () => {
  it('shows the empty state and delegates creation to the parent via both entry points', async () => {
    const { create } = show();
    const emptyButton = await screen.findByRole('button', {
      name: 'Crear mi primer servidor',
    });
    fireEvent.click(emptyButton);
    expect(create).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '＋ Crear servidor' }));
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('lists servers from the adapter and delegates opening to the parent', async () => {
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      list: vi.fn().mockResolvedValue({
        servers: [{ id: 'server-1', name: 'La Taberna' }],
        nextCursor: null,
      }),
    };
    const { open } = show(adapter);
    const button = await screen.findByRole('button', {
      name: 'Abrir La Taberna',
    });
    fireEvent.click(button);
    expect(open).toHaveBeenCalledWith('server-1');
  });

  it('shows a next-page control until all member servers are loaded', async () => {
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      list: vi
        .fn()
        .mockResolvedValueOnce({
          servers: [{ id: 'server-1', name: 'La Taberna' }],
          nextCursor: 'cursor-1',
        })
        .mockResolvedValueOnce({
          servers: [{ id: 'server-2', name: 'Otra comunidad' }],
          nextCursor: null,
        }),
    };
    show(adapter);
    await screen.findByRole('button', { name: 'Abrir La Taberna' });
    fireEvent.click(
      screen.getByRole('button', { name: 'Cargar más servidores' }),
    );
    await screen.findByRole('button', { name: 'Abrir Otra comunidad' });
    expect(
      screen.queryByRole('button', { name: 'Cargar más servidores' }),
    ).toBeNull();
  });

  it('shows the aggregate unread badge per server when the adapter reports it', async () => {
    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      list: vi.fn().mockResolvedValue({
        servers: [{ id: 'server-1', name: 'La Taberna' }],
        nextCursor: null,
      }),
    };
    const unreadAdapter: UnreadAdapter = {
      readServer: vi.fn().mockResolvedValue({
        serverId: 'server-1',
        hasUnread: true,
        unreadChannelIds: ['text-1'],
      }),
    };
    show(adapter, unreadAdapter);
    expect(await screen.findByText('Actividad sin leer')).toBeInTheDocument();
  });
});
