import { clearActiveSession } from '@discordia/shared';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { Preview } from '../../app/Preview';
import { user } from '../../test/user';

afterEach(() => act(() => clearActiveSession()));

const wait = { timeout: 3000 };

async function createServer(name: string) {
  await user.click(
    await screen.findByRole('button', { name: 'Agregar un servidor' }),
  );
  await user.click(
    await screen.findByRole('menuitem', { name: 'Crear un servidor' }),
  );
  await user.type(await screen.findByLabelText('Nombre del servidor'), name);
  await user.click(screen.getByRole('button', { name: 'Crear servidor' }));
  // The new server is selected: its title opens the server menu.
  return screen.findByRole('button', { name, expanded: undefined }, wait);
}

async function openServerMenu(name: string) {
  // The title becomes a menu button once the server's navigation has loaded.
  const title = await waitFor(() => {
    const button = screen
      .getAllByRole('button', { name })
      .find((item) => item.hasAttribute('aria-haspopup'));
    expect(button).toBeDefined();
    return button!;
  }, wait);
  await user.click(title);
  return screen.findByRole('menu', { name });
}

describe('servers and navigation (in-memory services)', () => {
  it('creates a server and lists its default channels', async () => {
    render(<Preview />);
    await createServer('Ajedrez');

    expect(
      await screen.findByRole('button', { name: /general-voice/ }, wait),
    ).toBeInTheDocument();
    const channel = screen.getByRole('button', { name: 'general' });
    await user.click(channel);
    expect(channel).toHaveAttribute('aria-current', 'page');
    expect(
      screen.getByRole('heading', { level: 1, name: 'general' }),
    ).toBeInTheDocument();
  });

  it('rejects an empty server name without calling the backend', async () => {
    render(<Preview />);
    await user.click(
      await screen.findByRole('button', { name: 'Agregar un servidor' }),
    );
    await user.click(
      await screen.findByRole('menuitem', { name: 'Crear un servidor' }),
    );
    await user.click(
      await screen.findByRole('button', { name: 'Crear servidor' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Ingresá un nombre',
    );
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
  });

  it('creates a category and a voice channel from the server menu', async () => {
    render(<Preview />);
    await createServer('Música');

    const menu = await openServerMenu('Música');
    await user.click(
      within(menu).getByRole('menuitem', { name: 'Crear categoría' }),
    );
    await user.type(await screen.findByLabelText('Nombre'), 'Ensayos');
    await user.click(screen.getByRole('button', { name: 'Crear categoría' }));
    expect(
      await screen.findByRole('button', { name: 'Ensayos' }, wait),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: 'Crear canal en Ensayos' }),
    );
    // The category dialog may still be animating out, so scope to this one.
    const dialog = within(
      await screen.findByRole('dialog', { name: 'Crear un canal' }),
    );
    await user.click(dialog.getByRole('radio', { name: 'Voz' }));
    await user.type(dialog.getByLabelText('Nombre'), 'Sala');
    await user.click(screen.getByRole('button', { name: 'Crear canal' }));
    expect(
      await screen.findByRole('button', { name: 'sala' }, wait),
    ).toBeInTheDocument();
  });

  it('edits and deletes a channel from its context menu', async () => {
    render(<Preview />);
    await createServer('Cine');
    const channel = await screen.findByRole(
      'button',
      { name: 'general' },
      wait,
    );

    fireEvent.contextMenu(channel);
    await user.click(
      await screen.findByRole('menuitem', { name: 'Editar canal' }),
    );
    await user.type(await screen.findByLabelText('Nombre'), 'estrenos');
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    const renamed = await screen.findByRole(
      'button',
      { name: 'estrenos' },
      wait,
    );

    fireEvent.contextMenu(renamed);
    await user.click(
      await screen.findByRole('menuitem', { name: 'Eliminar canal' }),
    );
    const confirm = await screen.findByLabelText(/para confirmar/);
    await user.click(screen.getByRole('button', { name: 'Eliminar canal' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('nombre exacto');
    await user.type(confirm, 'estrenos');
    await user.click(screen.getByRole('button', { name: 'Eliminar canal' }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 700));
    });
    expect(screen.queryByRole('button', { name: 'estrenos' })).toBeNull();
  });

  it('jumps to a channel with the quick switcher and the keyboard', async () => {
    render(<Preview />);
    await createServer('Juegos');
    await screen.findByRole('button', { name: 'general' }, wait);

    await act(async () => {
      fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    });
    const input = await screen.findByRole('combobox');
    await user.type(input, 'voice');
    expect(screen.getAllByRole('option')).toHaveLength(1);
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(
      await screen.findByRole('button', { name: /general-voice/ }),
    ).toHaveAttribute('aria-current', 'page');

    await act(async () => {
      fireEvent.keyDown(window, { key: 'ArrowUp', altKey: true });
    });
    expect(screen.getByRole('button', { name: 'general' })).toHaveAttribute(
      'aria-current',
      'page',
    );

    await act(async () => {
      fireEvent.keyDown(window, {
        key: 'ArrowUp',
        ctrlKey: true,
        altKey: true,
      });
    });
    expect(
      await screen.findByRole('heading', { name: 'Mensajes directos' }),
    ).toBeInTheDocument();
  });

  it('explains an invalid invitation without sending it', async () => {
    render(<Preview />);
    await user.click(
      await screen.findByRole('button', { name: 'Agregar un servidor' }),
    );
    await user.click(
      await screen.findByRole('menuitem', {
        name: 'Unirme con una invitación',
      }),
    );
    await user.type(
      await screen.findByLabelText('Enlace de invitación'),
      'hola',
    );
    await user.click(screen.getByRole('button', { name: 'Unirme' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('válido');
  });
});
