import { clearActiveSession, type ChannelPeople } from '@discordia/shared';
import { act, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Preview } from '../../app/Preview';
import { user } from '../../test/user';
import { PeopleProvider } from '../social/people';
import { PeoplePanel } from './PeoplePanel';

const wait = { timeout: 3000 };

afterEach(() => {
  act(() => clearActiveSession());
  localStorage.clear();
  vi.restoreAllMocks();
});

function model(overrides: Partial<ChannelPeople>): ChannelPeople {
  return {
    people: [],
    status: 'ready',
    hasMore: false,
    loadingMore: false,
    loadMore: vi.fn(async () => undefined),
    retry: vi.fn(),
    ...overrides,
  };
}

describe('people panel', () => {
  it('lists who can see the channel and opens a profile', async () => {
    const openProfile = vi.fn();
    const loadMore = vi.fn(async () => undefined);
    render(
      <PeopleProvider actions={{ openProfile, openDirect: vi.fn() }}>
        <PeoplePanel
          model={model({
            people: [
              { userId: 'u1', name: 'Ana', avatarUrl: null },
              { userId: 'u2', name: 'Beto', avatarUrl: null },
            ],
            hasMore: true,
            loadMore,
          })}
        />
      </PeopleProvider>,
    );
    expect(
      screen.getByRole('heading', { name: 'Personas del canal' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Quienes pueden ver este canal.'),
    ).toBeInTheDocument();
    // Without presence nobody is filed under a status heading.
    expect(screen.queryByText(/En línea/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Beto' }));
    expect(openProfile).toHaveBeenCalledWith('u2');
    await user.click(screen.getByRole('button', { name: 'Ver más personas' }));
    expect(loadMore).toHaveBeenCalled();
  });

  it('shows loading, empty and retryable error states', async () => {
    const retry = vi.fn();
    const view = render(<PeoplePanel model={model({ status: 'loading' })} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    view.rerender(<PeoplePanel model={model({})} />);
    expect(
      screen.getByText('No hay personas para mostrar.'),
    ).toBeInTheDocument();
    view.rerender(<PeoplePanel model={model({ status: 'error', retry })} />);
    await user.click(
      within(screen.getByRole('alert')).getByRole('button', {
        name: 'Reintentar',
      }),
    );
    expect(retry).toHaveBeenCalled();
  });
});

async function openGeneral() {
  render(<Preview />);
  await user.click(
    await screen.findByRole('button', { name: 'Agregar un servidor' }),
  );
  await user.click(
    await screen.findByRole('menuitem', { name: 'Crear un servidor' }),
  );
  await user.type(
    await screen.findByLabelText('Nombre del servidor'),
    'Ajedrez',
  );
  await user.click(screen.getByRole('button', { name: 'Crear servidor' }));
  await user.click(
    await screen.findByRole('button', { name: 'general' }, wait),
  );
}

describe('people panel in the workspace', () => {
  it('toggles from the channel header, remembers the choice and yields to search', async () => {
    await openGeneral();
    const toggle = await screen.findByRole(
      'button',
      { name: 'Personas del canal' },
      wait,
    );
    await user.click(toggle);
    expect(
      await screen.findByRole('heading', { name: 'Personas del canal' }),
    ).toBeInTheDocument();
    expect(localStorage.getItem('discordia.peoplePanel')).toBe('open');

    await user.click(screen.getByRole('button', { name: 'Buscar mensajes' }));
    expect(
      await screen.findByLabelText('Buscar en el servidor'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cerrar búsqueda' }));
    expect(
      await screen.findByRole('heading', { name: 'Personas del canal' }),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: 'Personas del canal' }),
    );
    expect(localStorage.getItem('discordia.peoplePanel')).toBe('closed');
  });

  it('offers no people button outside a text channel and survives blocked storage', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    await openGeneral();
    await user.click(
      await screen.findByRole('button', { name: 'Personas del canal' }, wait),
    );
    expect(
      await screen.findByRole('heading', { name: 'Personas del canal' }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /general-voice/ }));
    expect(
      screen.queryByRole('button', { name: 'Personas del canal' }),
    ).not.toBeInTheDocument();
  });
});
