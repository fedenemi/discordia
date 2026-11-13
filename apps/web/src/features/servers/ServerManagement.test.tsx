import { useEffect, useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ServerManagement, type ManagementSection } from './ServerManagement';

afterEach(cleanup);

it('mounts sections on first use and retains a draft when switching or closing management', () => {
  const retired = vi.fn();
  function Draft() {
    useEffect(() => retired, []);
    return <input aria-label="Borrador de permisos" defaultValue="" />;
  }
  function Workspace() {
    const [active, select] = useState<ManagementSection>();
    return (
      <>
        <button onClick={() => select('roles')}>Administrar servidor</button>
        <ServerManagement
          active={active}
          select={select}
          channels={<p>Canales</p>}
          roles={<Draft />}
          members={<p>Miembros</p>}
          invitations={null}
          moderation={null}
        />
      </>
    );
  }
  const view = render(<Workspace />);
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Administrar servidor' }));
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: 'Cambios sin guardar' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Miembros' }));
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(retired).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Roles y permisos' }));
  expect(screen.getByRole('textbox')).toHaveValue('Cambios sin guardar');
  fireEvent.click(screen.getByRole('button', { name: 'Volver a los canales' }));
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(retired).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Administrar servidor' }));
  expect(screen.getByRole('textbox')).toHaveValue('Cambios sin guardar');
  view.unmount();
  expect(retired).toHaveBeenCalledOnce();
});

it('keeps personal notification settings available to a member without administration permission', () => {
  render(
    <ServerManagement
      active="notifications"
      select={vi.fn()}
      canManageSettings={false}
      notifications={<p>Preferencias personales</p>}
      channels={null}
      roles={null}
      members={null}
      invitations={null}
      moderation={null}
    />,
  );
  expect(
    screen.getByRole('button', { name: 'Notificaciones' }),
  ).toBeInTheDocument();
  expect(screen.getByText('Preferencias personales')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'General' })).toBeNull();
});
