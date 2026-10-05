// apps/web/src/features/servers/my-servers/CreateServer.test.tsx
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  mockServersAdapter,
  ServerError,
  type ServersAdapter,
} from '@discordia/shared';
import { CreateServer } from './CreateServer';

afterEach(cleanup);

function show(adapter: ServersAdapter = mockServersAdapter) {
  const cancel = vi.fn();
  const created = vi.fn();
  render(<CreateServer adapter={adapter} cancel={cancel} created={created} />);
  return { cancel, created };
}

describe('CreateServer', () => {
  it('delegates cancellation to the parent without creating anything', () => {
    const { cancel } = show();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('validates an empty name before submitting', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Crear servidor' }));
    expect(
      screen.getByText('Ingresá un nombre para el servidor.'),
    ).toBeInTheDocument();
  });

  it('retains the name after a failed create and allows a successful retry', async () => {
    const successfulServer = {
      id: 'server-1',
      name: 'Comunidad',
      canDeleteChannels: true,
      channels: [],
    };

    const adapter: ServersAdapter = {
      ...mockServersAdapter,
      create: vi
        .fn()
        .mockRejectedValueOnce(new ServerError('No se pudo crear.'))
        .mockResolvedValue(successfulServer),
    };
    const { created } = show(adapter);
    fireEvent.change(screen.getByLabelText('Nombre del servidor'), {
      target: { value: 'Comunidad' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Crear servidor' }));
    await screen.findByText('No se pudo crear.');
    expect(screen.getByLabelText('Nombre del servidor')).toHaveValue(
      'Comunidad',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Crear servidor' }));
    await waitFor(() => expect(created).toHaveBeenCalledTimes(1));
    expect(created).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Comunidad' }),
    );
  });
});
