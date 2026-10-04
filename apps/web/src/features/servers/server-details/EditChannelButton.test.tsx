// apps/web/src/features/servers/server-details/EditChannelButton.test.tsx

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerChannel, ServersAdapter } from '@discordia/shared';
import { EditChannelButton } from './EditChannelButton';

const channel: ServerChannel = {
  id: 'channel-1',
  name: 'general',
  kind: 'text',
  topic: 'Canal principal',
  version: 1,
};

describe('EditChannelButton', () => {
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = vi.fn(function (
      this: HTMLDialogElement,
    ) {
      this.open = true;
    });
    HTMLDialogElement.prototype.close = vi.fn(function (
      this: HTMLDialogElement,
    ) {
      this.open = false;
    });
  });

  afterEach(cleanup);

  it('renders the edit button with accessibility label', () => {
    const adapter = { updateChannel: vi.fn() } as unknown as ServersAdapter;
    render(
      <EditChannelButton
        serverId="server-1"
        channel={channel}
        adapter={adapter}
        updated={vi.fn()}
      />,
    );

    const button = screen.getByRole('button', {
      name: 'Editar canal de texto general',
    });
    expect(button).toBeInTheDocument();
    expect(button).toHaveAttribute('title', 'Editar general');
  });

  it('opens dialog on click and can be cancelled', () => {
    const adapter = { updateChannel: vi.fn() } as unknown as ServersAdapter;
    render(
      <EditChannelButton
        serverId="server-1"
        channel={channel}
        adapter={adapter}
        updated={vi.fn()}
      />,
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'Editar canal de texto general' }),
    );
    expect(HTMLDialogElement.prototype.showModal).toHaveBeenCalledTimes(1);

    expect(
      screen.getByRole('heading', { name: 'Editar general' }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(HTMLDialogElement.prototype.close).toHaveBeenCalledTimes(1);
  });

  it('submits updated channel and invokes updated callback', async () => {
    const updatedChannel: ServerChannel = {
      ...channel,
      name: 'anuncios',
      topic: 'Noticias del servidor',
      version: 2,
    };
    const adapter = {
      updateChannel: vi.fn().mockResolvedValue(updatedChannel),
    } as unknown as ServersAdapter;
    const updated = vi.fn();

    render(
      <EditChannelButton
        serverId="server-1"
        channel={channel}
        adapter={adapter}
        updated={updated}
      />,
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'Editar canal de texto general' }),
    );

    fireEvent.change(screen.getByLabelText('Nombre del canal'), {
      target: { value: 'anuncios' },
    });
    fireEvent.change(screen.getByLabelText('Tema (opcional)'), {
      target: { value: 'Noticias del servidor' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    await waitFor(() => {
      expect(adapter.updateChannel).toHaveBeenCalledWith(
        'server-1',
        'channel-1',
        {
          name: 'anuncios',
          topic: 'Noticias del servidor',
          version: 1,
        },
      );
    });

    expect(updated).toHaveBeenCalledWith(updatedChannel);
    expect(HTMLDialogElement.prototype.close).toHaveBeenCalled();
  });
});
