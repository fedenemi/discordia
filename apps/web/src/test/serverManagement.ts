import { fireEvent, screen, within } from '@testing-library/react';

export function expandServerRail() {
  const toggle = screen.queryByRole('button', {
    name: 'Expandir barra lateral',
  });
  if (toggle) fireEvent.click(toggle);
}

/** Follow the visible management entry before exercising its existing actions. */
export function openServerManagement(
  section:
    'Canales' | 'Roles y permisos' | 'Miembros' | 'Invitaciones' | 'Moderación',
) {
  if (
    !screen.queryByRole('navigation', { name: 'Secciones de administración' })
  ) {
    const entry = screen.getByRole('button', { name: 'Administrar servidor' });
    fireEvent.click(entry);
  }
  const navigation = screen.getByRole('navigation', {
    name: 'Secciones de administración',
  });
  fireEvent.click(within(navigation).getByRole('button', { name: section }));
}
