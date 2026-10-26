import { act } from 'react';
import { expect, it, vi } from 'vitest';
import {
  getActiveSession,
  RoleError,
  setActiveSession,
  clearActiveSession,
  type ChannelRoleOverrides,
} from '@discordia/shared';
import {
  deferred,
  otherServerId,
  role,
  secondRole,
  session,
} from '../../../../../packages/shared/src/roles/testFixtures';
import {
  channelId,
  otherChannelId,
  snapshot,
} from '../../../../../packages/shared/src/roles/channelRoleOverrides.testFixtures';
import {
  back,
  click,
  control,
  controls,
  disabled,
  edit,
  open,
  reviewAndSave,
  select,
  server,
  services,
  text,
} from '../../../tests/channelPermissionsWorkspace';

it.each([false, undefined])(
  'does not infer override authority from deletion when hint=%s',
  async hint => {
    const api = await open(undefined, {
      server: { ...server, canDeleteChannels: true, canManageChannelPermissions: hint },
    });
    expect(controls(api.root, 'Permisos por canal')).toHaveLength(0);
    expect(api.rolesAdapter.list).not.toHaveBeenCalled();
  },
);
it('opens independently of delete authority and reads only after selection', async () => {
  const api = await open();
  expect(api.rolesAdapter.list).not.toHaveBeenCalled();
  await edit(api.root);
  expect(api.adapter.read).toHaveBeenCalledWith(
    { serverId: server.id, channelId, roleId: role.id },
    expect.any(AbortSignal),
  );
  expect(disabled(control(api.root, 'Revisar cambios'))).toBe(true);
  expect(
    control(api.root, 'Enviar mensajes: Denegar').props.accessibilityState.checked,
  ).toBe(true);
  expect(controls(api.root, 'Hablar: Heredar')).toHaveLength(0);
});
it('exposes voice-only choices and all three native radio states', async () => {
  const api = services();
  vi.mocked(api.adapter.read).mockResolvedValue({
    ...snapshot,
    channelId: otherChannelId,
    deny: [],
  });
  const { root } = await open(api);
  await edit(root, 'Voice');
  expect(control(root, 'Hablar: Heredar').props.accessibilityRole).toBe('radio');
  await click(root, 'Hablar: Denegar');
  expect(control(root, 'Hablar: Denegar').props.accessibilityState.checked).toBe(true);
  expect(control(root, 'Hablar: Heredar').props.accessibilityState.checked).toBe(false);
  expect(controls(root, 'Enviar mensajes: Heredar')).toHaveLength(0);
});
it('requires explicit confirmation naming the pair, and saves one complete replacement', async () => {
  const api = await open();
  await edit(api.root);
  await click(api.root, 'Enviar mensajes: Permitir');
  await click(api.root, 'Revisar cambios');
  expect(text(api.root)).toMatch(/Canal:\s+General\s+· Rol:\s+Study\s+TEAM/);
  expect(api.adapter.replace).not.toHaveBeenCalled();
  await click(api.root, 'Cancelar confirmación');
  expect(api.adapter.replace).not.toHaveBeenCalled();
  await reviewAndSave(api.root);
  expect(api.adapter.replace).toHaveBeenCalledExactlyOnceWith(
    { serverId: server.id, channelId, roleId: role.id },
    { allow: ['send_messages', 'view_channels'], deny: [], version: '1' },
    expect.any(AbortSignal),
  );
  expect(api.refresh).toHaveBeenCalledTimes(1);
  expect(text(api.root)).toContain('Permisos del canal guardados correctamente.');
});
it('invalidates consent when the draft changes', async () => {
  const api = await open();
  await edit(api.root);
  await click(api.root, 'Enviar mensajes: Permitir');
  await click(api.root, 'Revisar cambios');
  await click(api.root, 'Ver canal: Denegar');
  expect(controls(api.root, 'Confirmar permisos')).toHaveLength(0);
  expect(api.adapter.replace).not.toHaveBeenCalled();
});
it('discards locally and stages inheritance reset for confirmation', async () => {
  const api = await open();
  await edit(api.root);
  await click(api.root, 'Enviar mensajes: Permitir');
  await click(api.root, 'Descartar cambios');
  expect(
    control(api.root, 'Enviar mensajes: Denegar').props.accessibilityState.checked,
  ).toBe(true);
  expect(api.adapter.replace).not.toHaveBeenCalled();
  await click(api.root, 'Restablecer herencia');
  expect(api.adapter.replace).not.toHaveBeenCalled();
  await reviewAndSave(api.root);
  expect(api.adapter.replace).toHaveBeenCalledWith(
    expect.anything(),
    { allow: [], deny: [], version: '1' },
    expect.any(AbortSignal),
  );
});
it('retains a draft and review after native Back unmounts the dialog controls', async () => {
  const api = await open();
  await edit(api.root);
  await click(api.root, 'Enviar mensajes: Permitir');
  await back(api.root);
  expect(controls(api.root, 'Enviar mensajes: Permitir')).toHaveLength(0);
  await click(api.root, 'Permisos por canal');
  expect(
    control(api.root, 'Enviar mensajes: Permitir').props.accessibilityState.checked,
  ).toBe(true);
  expect(api.adapter.read).toHaveBeenCalledTimes(1);
});
it('blocks duplicate writes, dismissal and selection while saving', async () => {
  const pending = deferred<ChannelRoleOverrides>();
  const api = services();
  vi.mocked(api.adapter.replace).mockReturnValue(pending.promise);
  const { root } = await open(api);
  await edit(root);
  await click(root, 'Enviar mensajes: Permitir');
  await reviewAndSave(root);
  expect(disabled(control(root, 'Cerrar permisos por canal'))).toBe(true);
  await back(root);
  expect(control(root, 'Guardando permisos…')).toBeDefined();
  expect(api.adapter.replace).toHaveBeenCalledTimes(1);
  await act(async () =>
    pending.resolve({
      ...snapshot,
      allow: ['send_messages', 'view_channels'],
      deny: [],
      version: '2',
    }),
  );
});
it.each(['version_conflict', 'update_uncertain'] as const)(
  'keeps %s recovery across Close and requires fresh review',
  async code => {
    const api = services();
    vi.mocked(api.adapter.replace).mockRejectedValueOnce(new RoleError(code));
    const { root } = await open(api);
    await edit(root);
    await click(root, 'Enviar mensajes: Permitir');
    await reviewAndSave(root);
    await click(root, 'Cerrar permisos por canal');
    await click(root, 'Permisos por canal');
    expect(disabled(control(root, 'Revisar cambios'))).toBe(true);
    await click(root, 'Descartar cambios');
    expect(disabled(control(root, 'Revisar cambios'))).toBe(true);
    vi.mocked(api.adapter.read).mockResolvedValueOnce({
      ...snapshot,
      deny: [],
      version: '2',
    });
    await click(root, 'Leer permisos guardados');
    expect(text(root)).toContain('Permisos guardados actualmente:');
    expect(disabled(control(root, 'Revisar cambios'))).toBe(true);
    await click(root, 'Usar permisos guardados');
    expect(
      control(root, 'Enviar mensajes: Heredar').props.accessibilityState.checked,
    ).toBe(true);
    expect(api.adapter.replace).toHaveBeenCalledTimes(1);
    await click(root, 'Enviar mensajes: Denegar');
    await reviewAndSave(root);
    expect(api.adapter.replace).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ version: '2' }),
      expect.any(AbortSignal),
    );
  },
);
it.each(['forbidden', 'session_expired', 'unavailable'] as const)(
  'withdraws protected controls after %s',
  async code => {
    const api = services();
    vi.mocked(api.adapter.replace).mockRejectedValue(new RoleError(code));
    const { root } = await open(api);
    await edit(root);
    await click(root, 'Enviar mensajes: Permitir');
    await reviewAndSave(root);
    expect(controls(root, 'Enviar mensajes: Permitir')).toHaveLength(0);
    expect(text(root)).not.toContain(role.name);
    expect(text(root)).toContain(new RoleError(code).message);
    expect(getActiveSession()?.identity.sessionId).toBe(session.identity.sessionId);
  },
);
it('keeps an acknowledged save successful when navigation refresh fails', async () => {
  const api = services();
  api.refresh.mockImplementation(() => {
    throw new Error('offline');
  });
  const { root } = await open(api);
  await edit(root);
  await click(root, 'Enviar mensajes: Permitir');
  await reviewAndSave(root);
  expect(text(root)).toContain('Permisos guardados en este canal.');
  expect(api.adapter.replace).toHaveBeenCalledTimes(1);
  expect(disabled(control(root, 'Revisar cambios'))).toBe(true);
});
it('keeps the same login draft on token renewal but retires it on login replacement', async () => {
  const api = await open();
  await edit(api.root);
  await click(api.root, 'Enviar mensajes: Permitir');
  await act(async () =>
    setActiveSession({ ...session, accessToken: 'renewed-test-access' }),
  );
  expect(
    control(api.root, 'Enviar mensajes: Permitir').props.accessibilityState.checked,
  ).toBe(true);
  await act(async () =>
    setActiveSession({
      ...session,
      identity: { ...session.identity, sessionId: otherServerId },
    }),
  );
  expect(controls(api.root, 'Enviar mensajes: Permitir')).toHaveLength(0);
  expect(api.adapter.replace).not.toHaveBeenCalled();
});
it('ignores a late acknowledgement after logout and cancels its request', async () => {
  const pending = deferred<ChannelRoleOverrides>();
  const api = services();
  vi.mocked(api.adapter.replace).mockReturnValue(pending.promise);
  const { root } = await open(api);
  await edit(root);
  await click(root, 'Enviar mensajes: Permitir');
  await reviewAndSave(root);
  const signal = vi.mocked(api.adapter.replace).mock.calls[0][2];
  await act(async () => clearActiveSession());
  expect(signal.aborted).toBe(true);
  await act(async () => pending.resolve({ ...snapshot, version: '2' }));
  expect(api.refresh).not.toHaveBeenCalled();
  expect(controls(root, 'Permisos por canal')).toHaveLength(0);
});
it('retires removed channels and server replacement without a late protected result', async () => {
  const pending = deferred<ChannelRoleOverrides>();
  const api = services();
  vi.mocked(api.adapter.read).mockReturnValue(pending.promise);
  const view = await open(api);
  await edit(view.root);
  await view.render({ server: { ...server, channels: [] } });
  await act(async () => pending.resolve(snapshot));
  expect(controls(view.root, 'Enviar mensajes: Denegar')).toHaveLength(0);
  await view.render({ server: { ...server, id: otherServerId } });
  expect(controls(view.root, 'Buscar canal')).toHaveLength(0);
});
it('pages roles by ID even when their names match', async () => {
  const api = services();
  api.rolesAdapter.list
    .mockResolvedValueOnce({ roles: [role], nextCursor: 'next' })
    .mockResolvedValueOnce({
      roles: [{ ...secondRole, name: role.name }],
      nextCursor: null,
    });
  vi.mocked(api.adapter.read).mockResolvedValue({ ...snapshot, roleId: secondRole.id });
  const { root } = await open(api);
  await click(root, 'Permisos por canal');
  await click(root, 'Cargar más roles');
  await select(root, 'Buscar canal', 'General');
  await select(root, 'Buscar rol en la lista cargada', `${role.name} · ${secondRole.id}`);
  expect(api.adapter.read).toHaveBeenCalledWith(
    expect.objectContaining({ roleId: secondRole.id }),
    expect.any(AbortSignal),
  );
});
it('disables confirmation and editing while navigation is stale', async () => {
  const api = await open();
  await edit(api.root);
  await click(api.root, 'Enviar mensajes: Permitir');
  await click(api.root, 'Revisar cambios');
  await api.render({ stale: true });
  expect(controls(api.root, 'Confirmar permisos')).toHaveLength(0);
  expect(disabled(control(api.root, 'Enviar mensajes: Permitir'))).toBe(true);
  expect(api.adapter.replace).not.toHaveBeenCalled();
});
