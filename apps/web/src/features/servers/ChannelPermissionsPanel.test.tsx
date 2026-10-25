import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  RoleError,
  type ChannelRoleOverrides,
  type ServerDetail,
} from '@discordia/shared';
import {
  deferred,
  role,
  secondRole,
  session,
} from '../../../../../packages/shared/src/roles/testFixtures';
import {
  channelId,
  otherChannelId,
  overrideAdapter,
  snapshot,
} from '../../../../../packages/shared/src/roles/channelRoleOverrides.testFixtures';
import { testRolesAdapter } from '../../test/rolesAdapter';
import { ToastProvider } from '../../components/ui/ActionToast';
import { ChannelPermissionsPanel } from './ChannelPermissionsPanel';

const server: ServerDetail = {
  id: role.serverId,
  name: 'Study',
  ownerMembershipId: session.identity.userId,
  orderVersion: '1',
  categories: [],
  canManageChannelPermissions: true,
  channels: [
    { id: channelId, name: 'general', kind: 'text', position: 0, version: 1 },
    {
      id: otherChannelId,
      name: 'meeting',
      kind: 'voice',
      position: 1,
      version: 1,
    },
  ],
};
beforeEach(() => setActiveSession(session));
afterEach(() => {
  cleanup();
  clearActiveSession();
});
function fixture() {
  return {
    server,
    adapter: overrideAdapter(),
    refresh: vi.fn(),
    rolesAdapter: {
      ...testRolesAdapter,
      list: vi.fn(async () => ({
        roles: [role, secondRole],
        nextCursor: null as string | null,
      })),
    },
  };
}
function show(props = fixture()) {
  return {
    ...render(
      <ToastProvider>
        <ChannelPermissionsPanel {...props} />
      </ToastProvider>,
    ),
    props,
  };
}
async function select(channel = channelId, selectedRole = role.id) {
  await screen.findByRole('option', { name: /posición 1/ });
  fireEvent.change(screen.getByRole('combobox', { name: 'Canal' }), {
    target: { value: channel },
  });
  fireEvent.change(screen.getByRole('combobox', { name: 'Rol' }), {
    target: { value: selectedRole },
  });
  await screen.findByRole('group', { name: 'Ver canal' });
}
function choose(permission: string, value: string) {
  fireEvent.click(
    within(screen.getByRole('group', { name: permission })).getByRole('radio', {
      name: value,
    }),
  );
}
function review() {
  fireEvent.click(screen.getByRole('button', { name: 'Revisar y guardar' }));
}
function save() {
  review();
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar cambios' }));
}

describe('Web channel permission editor', () => {
  it('defers the pair read until both IDs are selected, and distinguishes inherited, allowed and denied choices', async () => {
    const { props } = show();
    expect(props.adapter.read).not.toHaveBeenCalled();
    await select();
    expect(props.adapter.read).toHaveBeenCalledExactlyOnceWith(
      { serverId: server.id, channelId, roleId: role.id },
      expect.any(AbortSignal),
    );
    expect(
      within(screen.getByRole('group', { name: 'Ver canal' })).getByRole(
        'radio',
        { name: 'Permitir' },
      ),
    ).toBeChecked();
    expect(
      within(screen.getByRole('group', { name: 'Enviar mensajes' })).getByRole(
        'radio',
        { name: 'Denegar' },
      ),
    ).toBeChecked();
    expect(
      within(
        screen.getByRole('group', { name: 'Reaccionar a mensajes' }),
      ).getByRole('radio', { name: 'Heredar' }),
    ).toBeChecked();
    expect(screen.queryByRole('group', { name: 'Hablar' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Revisar y guardar' }),
    ).toBeDisabled();
  });
  it('requires confirmation, permits cancellation, submits once and displays the acknowledged result', async () => {
    const { props } = show();
    await select();
    choose('Enviar mensajes', 'Permitir');
    review();
    expect(props.adapter.replace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar guardado' }));
    expect(props.adapter.replace).not.toHaveBeenCalled();
    save();
    await screen.findByText('Permisos del canal guardados.');
    expect(props.adapter.replace).toHaveBeenCalledExactlyOnceWith(
      { serverId: server.id, channelId, roleId: role.id },
      { allow: ['send_messages', 'view_channels'], deny: [], version: '1' },
      expect.any(AbortSignal),
    );
    expect(props.refresh).toHaveBeenCalledTimes(1);
    expect(props.rolesAdapter.replacePermissions).not.toHaveBeenCalled();
  });
  it('discards only the local draft and resets inheritance only after a deliberate confirmed save', async () => {
    const { props } = show();
    await select();
    choose('Enviar mensajes', 'Permitir');
    expect(screen.getByRole('combobox', { name: 'Canal' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Descartar borrador' }));
    expect(props.adapter.replace).not.toHaveBeenCalled();
    expect(screen.getByRole('combobox', { name: 'Canal' })).not.toBeDisabled();
    fireEvent.click(
      screen.getByRole('button', { name: 'Heredar todos los permisos' }),
    );
    save();
    await waitFor(() =>
      expect(props.adapter.replace).toHaveBeenCalledWith(
        expect.anything(),
        { allow: [], deny: [], version: '1' },
        expect.any(AbortSignal),
      ),
    );
  });
  it('shows only applicable voice choices and reads a different channel independently', async () => {
    const props = fixture();
    vi.mocked(props.adapter.read).mockImplementation(async (scope) => ({
      ...scope,
      allow: [],
      deny: [],
      version: '8',
      accessVersion: '10',
    }));
    show(props);
    await select(otherChannelId);
    expect(screen.getByRole('group', { name: 'Hablar' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Enviar mensajes' })).toBeNull();
    choose('Hablar', 'Denegar');
    save();
    await waitFor(() =>
      expect(props.adapter.replace).toHaveBeenCalledWith(
        { serverId: server.id, channelId: otherChannelId, roleId: role.id },
        { allow: [], deny: ['speak'], version: '8' },
        expect.any(AbortSignal),
      ),
    );
  });
  it.each(['version_conflict', 'update_uncertain'] as const)(
    'preserves the draft after %s and requires a fresh read plus explicit adoption',
    async (code) => {
      const props = fixture();
      vi.mocked(props.adapter.replace).mockRejectedValueOnce(
        new RoleError(code),
      );
      show(props);
      await select();
      choose('Enviar mensajes', 'Permitir');
      save();
      await screen.findByText(/El guardado necesita revisión/);
      fireEvent.click(
        screen.getByRole('button', { name: 'Descartar borrador' }),
      );
      expect(
        screen.getByRole('button', { name: 'Revisar y guardar' }),
      ).toBeDisabled();
      vi.mocked(props.adapter.read).mockResolvedValueOnce({
        ...snapshot,
        allow: [],
        deny: [],
        version: '2',
      });
      fireEvent.click(
        screen.getByRole('button', { name: 'Leer permisos actuales' }),
      );
      await screen.findByRole('region', {
        name: 'Permisos actuales para revisar',
      });
      expect(props.adapter.replace).toHaveBeenCalledTimes(1);
      expect(
        screen.getByRole('button', { name: 'Revisar y guardar' }),
      ).toBeDisabled();
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Usar esta lectura y reemplazar el borrador',
        }),
      );
      choose('Ver canal', 'Denegar');
      save();
      await waitFor(() =>
        expect(props.adapter.replace).toHaveBeenCalledTimes(2),
      );
      expect(vi.mocked(props.adapter.replace).mock.calls[1][1].version).toBe(
        '2',
      );
    },
  );
  it('prevents duplicate saves and scope changes while acknowledgement is pending', async () => {
    const props = fixture();
    const pending = deferred<ChannelRoleOverrides>();
    vi.mocked(props.adapter.replace).mockReturnValue(pending.promise);
    show(props);
    await select();
    choose('Ver canal', 'Denegar');
    save();
    expect(screen.getByRole('combobox', { name: 'Rol' })).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Revisar y guardar' }),
    ).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Revisar y guardar' }));
    expect(props.adapter.replace).toHaveBeenCalledTimes(1);
    await act(async () =>
      pending.resolve({
        ...snapshot,
        allow: [],
        deny: ['send_messages', 'view_channels'],
        version: '2',
      }),
    );
  });
  it.each(['forbidden', 'session_expired', 'unavailable'] as const)(
    'withdraws protected controls after backend %s despite the positive UI hint',
    async (code) => {
      const props = fixture();
      vi.mocked(props.adapter.replace).mockRejectedValue(new RoleError(code));
      show(props);
      await select();
      choose('Ver canal', 'Denegar');
      save();
      await waitFor(() =>
        expect(screen.queryByRole('group', { name: 'Ver canal' })).toBeNull(),
      );
      expect(props.adapter.replace).toHaveBeenCalledTimes(1);
    },
  );
  it('retains a draft across token renewal and hiding presentation, but clears it for a new login', async () => {
    const props = fixture();
    const panel = (hidden: boolean) => (
      <ToastProvider>
        <div hidden={hidden}>
          <ChannelPermissionsPanel {...props} />
        </div>
      </ToastProvider>
    );
    const view = render(panel(false));
    await select();
    choose('Enviar mensajes', 'Permitir');
    view.rerender(panel(true));
    await act(async () =>
      setActiveSession({ ...session, accessToken: 'renewed-test-token' }),
    );
    view.rerender(panel(false));
    expect(
      within(screen.getByRole('group', { name: 'Enviar mensajes' })).getByRole(
        'radio',
        { name: 'Permitir' },
      ),
    ).toBeChecked();
    expect(props.adapter.read).toHaveBeenCalledTimes(1);
    await act(async () =>
      setActiveSession({
        ...session,
        identity: {
          ...session.identity,
          sessionId: '99999999-9999-4999-8999-999999999999',
        },
      }),
    );
    expect(screen.getByRole('combobox', { name: 'Rol' })).toHaveValue('');
    expect(screen.queryByRole('group', { name: 'Ver canal' })).toBeNull();
  });
  it('retires a pending read when authority disappears and ignores its late result', async () => {
    const props = fixture();
    const pending = deferred<ChannelRoleOverrides>();
    vi.mocked(props.adapter.read).mockReturnValue(pending.promise);
    const view = show(props);
    await screen.findByRole('option', { name: /posición 1/ });
    fireEvent.change(screen.getByRole('combobox', { name: 'Canal' }), {
      target: { value: channelId },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Rol' }), {
      target: { value: role.id },
    });
    const signal = vi.mocked(props.adapter.read).mock.calls[0][1];
    view.rerender(
      <ToastProvider>
        <ChannelPermissionsPanel
          {...props}
          server={{ ...server, canManageChannelPermissions: false }}
        />
      </ToastProvider>,
    );
    expect(signal.aborted).toBe(true);
    await act(async () => pending.resolve(snapshot));
    expect(
      screen.queryByRole('region', { name: 'Permisos por canal' }),
    ).toBeNull();
  });
  it('does not mount a catalog without the navigation hint', () => {
    const props = fixture();
    show({
      ...props,
      server: { ...server, canManageChannelPermissions: undefined },
    });
    expect(props.rolesAdapter.list).not.toHaveBeenCalled();
    expect(props.adapter.read).not.toHaveBeenCalled();
  });
  it('paginates duplicate role names by stable ID and targets the selected role', async () => {
    const props = fixture();
    props.rolesAdapter.list
      .mockResolvedValueOnce({ roles: [role], nextCursor: 'page-2' })
      .mockResolvedValueOnce({ roles: [secondRole], nextCursor: null });
    vi.mocked(props.adapter.read).mockImplementation(async (scope) => ({
      ...snapshot,
      ...scope,
    }));
    show(props);
    await screen.findByRole('button', { name: 'Cargar más roles' });
    fireEvent.click(screen.getByRole('button', { name: 'Cargar más roles' }));
    await screen.findByRole('option', { name: new RegExp('posición 2') });
    await select(channelId, secondRole.id);
    expect(props.adapter.read).toHaveBeenCalledWith(
      { serverId: server.id, channelId, roleId: secondRole.id },
      expect.any(AbortSignal),
    );
  });
  it('keeps a confirmed save successful when navigation refresh fails', async () => {
    const props = fixture();
    props.refresh.mockImplementation(() => {
      throw new Error('test refresh failure');
    });
    show(props);
    await select();
    choose('Ver canal', 'Denegar');
    save();
    await screen.findByText(/Los permisos se guardaron, pero/);
    expect(props.adapter.replace).toHaveBeenCalledTimes(1);
  });
});
