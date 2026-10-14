import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clearActiveSession,
  RoleError,
  setActiveSession,
  type RolePermission,
} from '@discordia/shared';
import {
  session,
  serverId,
  deferred,
} from '../../../../../packages/shared/src/roles/testFixtures';
import {
  permissionLabels,
  permissionService,
  savedRole,
  rolePermissionEditorContract,
  type OpenPermissionEditor,
} from '../../../../../scripts/rolePermissionEditor.contract';
import { RolesPanel } from './RolesPanel';

beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});

async function settle(action: () => void) {
  await act(async () => {
    action();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function button(label: string | RegExp) {
  return screen.getAllByRole<HTMLButtonElement>('button', { name: label })[0];
}
function checkbox(permission: RolePermission) {
  return screen.getByRole<HTMLInputElement>('checkbox', {
    name: permissionLabels[permission],
  });
}
function editButtons() {
  return within(
    screen.getByRole('region', { name: 'Catálogo de roles' }),
  ).getAllByRole<HTMLButtonElement>('button', { name: /^Editar permisos/ });
}

const open: OpenPermissionEditor = async (api) => {
  const view = render(<RolesPanel serverId={serverId} adapter={api} />);
  await settle(() => fireEvent.click(button('Roles')));
  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(1));
  await screen.findByText(/Catálogo (?:completo|parcial)\./);
  return {
    click: (label) => settle(() => fireEvent.click(button(label))),
    select: (index = 0) => settle(() => fireEvent.click(editButtons()[index])),
    toggle: (permission) => settle(() => fireEvent.click(checkbox(permission))),
    checked: (permission) => checkbox(permission).checked,
    disabled: (label) => {
      const controls = screen.queryAllByRole<HTMLButtonElement>('button', {
        name: label,
      });
      if (controls.length) return controls.every((control) => control.disabled);
      return screen.getByRole<HTMLInputElement>('checkbox', { name: label })
        .disabled;
    },
    checkboxCount: () => screen.queryAllByRole('checkbox').length,
    has: (text) => screen.queryAllByText(text).length > 0,
    editorVisible: () =>
      screen.queryByRole('button', {
        name: /^(?:Guardar|Guardando) permisos/,
      }) !== null,
    savedVisible: () =>
      screen.queryByRole('region', { name: /permisos guardados/i }) !== null,
    savedText: () =>
      screen.getByRole('region', { name: /permisos guardados/i }).textContent ??
      '',
    editLabels: () =>
      editButtons().map(
        (control) =>
          control.getAttribute('aria-label') ?? control.textContent ?? '',
      ),
    setName: (value) =>
      settle(() =>
        fireEvent.change(screen.getByLabelText('Nombre del rol'), {
          target: { value },
        }),
      ),
    dismiss: () =>
      settle(() =>
        fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }),
      ),
    submitTwice: () => {
      const submit = button('Guardar permisos');
      return settle(() => {
        fireEvent.click(submit);
        fireEvent.click(submit);
      });
    },
    replace: (id, adapter) =>
      settle(() =>
        view.rerender(<RolesPanel serverId={id} adapter={adapter} />),
      ),
    settle,
  };
};

rolePermissionEditorContract('Web', open);

describe('Web permission editor accessibility (DIS-180)', () => {
  it.each(['success', 'failure'] as const)(
    'announces an acknowledged save politely before a refresh %s settles',
    async (outcome) => {
      const api = permissionService();
      const acknowledgement = deferred<typeof savedRole>();
      const refresh = deferred<{
        roles: readonly (typeof savedRole)[];
        nextCursor: null;
      }>();
      api.replacePermissions.mockReturnValueOnce(acknowledgement.promise);
      api.list
        .mockResolvedValueOnce({ roles: [savedRole], nextCursor: null })
        .mockReturnValueOnce(refresh.promise);
      const ui = await open(api);
      await ui.select();
      await ui.click('Guardar permisos');
      expect(ui.savedVisible()).toBe(false);
      await ui.settle(() =>
        acknowledgement.resolve({ ...savedRole, version: 9 }),
      );
      expect(api.list).toHaveBeenCalledTimes(2);
      const announcement = () =>
        Array.from(
          screen
            .getByRole('dialog')
            .querySelectorAll('[role="status"], [aria-live="polite"]'),
        ).find((node) =>
          /permisos.*guardad|guardad.*permisos/i.test(node.textContent ?? ''),
        );
      // role=status is implicitly polite; an explicit assertive override is invalid.
      expect(announcement()).toBeDefined();
      expect(announcement()).not.toHaveAttribute('aria-live', 'assertive');
      expect(announcement()).not.toHaveAttribute('aria-live', 'off');
      expect(ui.savedText()).toMatch(/versión\s*:?\s*9/i);
      await ui.settle(() => {
        if (outcome === 'failure')
          refresh.reject(new RoleError('network_error'));
        else
          refresh.resolve({
            roles: [{ ...savedRole, version: 9 }],
            nextCursor: null,
          });
      });
      expect(announcement()).toBeDefined();
      expect(ui.savedText()).toMatch(/versión\s*:?\s*9/i);
      expect(ui.has(new RoleError('network_error').message)).toBe(
        outcome === 'failure',
      );
      expect(api.replacePermissions).toHaveBeenCalledTimes(1);
    },
  );

  it('uses native Spanish-labelled checkbox inputs with checked state', async () => {
    const ui = await open(permissionService());
    await ui.select();
    for (const permission of Object.keys(
      permissionLabels,
    ) as RolePermission[]) {
      const control = checkbox(permission);
      expect(control.tagName).toBe('INPUT');
      expect(control.type).toBe('checkbox');
      expect(control.labels?.length).toBeGreaterThan(0);
    }
    await ui.toggle('manage_messages');
    expect(checkbox('manage_messages')).toBeChecked();
  });

  it('contains focus including editor controls, supports Escape and restores focus to Roles', async () => {
    const ui = await open(permissionService());
    await ui.select();
    const dialog = screen.getByRole('dialog');
    const controls = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled)',
      ),
    );
    const first = controls[0];
    const last = controls.at(-1)!;
    last.focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(first).toHaveFocus();
    first.focus();
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(last).toHaveFocus();
    await ui.dismiss();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(button('Roles')).toHaveFocus();
  });
});
