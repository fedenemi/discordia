import { fireEvent, screen, within } from '@testing-library/react';

/** Follow the visible management entry before exercising its existing actions. */
export function openServerManagement(
  section:
    'Canales' | 'Roles y permisos' | 'Miembros' | 'Invitaciones' | 'Moderación',
) {
  const entry = screen.getByRole('button', { name: 'Administrar servidor' });
  if (entry.getAttribute('aria-expanded') !== 'true') fireEvent.click(entry);
  const navigation = screen.getByRole('navigation', {
    name: 'Secciones de administración',
  });
  fireEvent.click(within(navigation).getByRole('button', { name: section }));
}
