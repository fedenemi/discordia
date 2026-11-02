import { act } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setAuthenticatedUser,
  type OwnProfile,
} from '@discordia/shared';
import { ToastProvider } from '../../components/ui/ActionToast';
import { ProfileScreen } from './ProfileScreen';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let view: Root | undefined;
afterEach(async () => {
  await act(async () => view?.unmount());
  clearActiveSession();
});
function text(root: TestInstance): string {
  return root.children
    .map(child => (typeof child === 'string' ? child : text(child)))
    .join(' ');
}

it('shows the application success toast on Android only after the profile save is acknowledged', async () => {
  const profile: OwnProfile = {
    displayName: 'Original',
    description: null,
    avatarUrl: null,
    registeredAt: null,
  };
  let confirm!: (value: OwnProfile) => void;
  const updater = vi.fn(
    () =>
      new Promise<OwnProfile>(resolve => {
        confirm = resolve;
      }),
  );
  setAuthenticatedUser({ displayName: 'Original', email: 'profile@example.com' });
  view = createRoot({ textComponentTypes: ['Text'] });
  await act(async () =>
    view!.render(
      <ToastProvider>
        <ProfileScreen
          initialEditing
          back={vi.fn()}
          logout={vi.fn()}
          logoutBusy={false}
          logoutError=""
          configurePin={vi.fn()}
          reader={async () => profile}
          updater={updater}
          pickAvatar={async () => undefined}
        />
      </ToastProvider>,
    ),
  );
  const name = view.container.queryAll(
    node => node.type === 'TextInput' && node.props.accessibilityLabel === 'Nombre',
  )[0];
  await act(async () => name.props.onChangeText('Actualizado'));
  const save = view.container.queryAll(
    node => node.type === 'Pressable' && text(node) === 'Guardar cambios',
  )[0];
  await act(async () => save.props.onPress());
  expect(updater).toHaveBeenCalledOnce();
  expect(text(view.container)).not.toContain('Perfil actualizado correctamente.');
  await act(async () => confirm({ ...profile, displayName: 'Actualizado' }));
  expect(text(view.container)).toContain('Perfil actualizado correctamente.');
  expect(view.container.queryAll(node => node.type === 'Modal')).toHaveLength(0);
});

it('edits a Unicode custom status and displays the saved text on Android', async () => {
  const profile: OwnProfile = {
    displayName: 'Original',
    description: null,
    avatarUrl: null,
    registeredAt: null,
  };
  const updater = vi.fn(async input => ({
    ...profile,
    customStatus: input.customStatus ?? '',
  }));
  setAuthenticatedUser({ displayName: 'Original', email: 'status@example.com' });
  view = createRoot({ textComponentTypes: ['Text'] });
  await act(async () =>
    view!.render(
      <ToastProvider>
        <ProfileScreen
          initialEditing
          back={vi.fn()}
          logout={vi.fn()}
          logoutBusy={false}
          logoutError=""
          configurePin={vi.fn()}
          reader={async () => profile}
          updater={updater}
          pickAvatar={async () => undefined}
        />
      </ToastProvider>,
    ),
  );
  const input = view.container.queryAll(
    node =>
      node.type === 'TextInput' &&
      node.props.accessibilityLabel === 'Estado personalizado',
  )[0];
  await act(async () => input.props.onChangeText('😀'.repeat(65)));
  const save = () =>
    view!.container.queryAll(
      node => node.type === 'Pressable' && text(node) === 'Guardar cambios',
    )[0];
  await act(async () => save().props.onPress());
  expect(updater).not.toHaveBeenCalled();
  expect(text(view.container)).toContain('Usá hasta 64 caracteres');
  await act(async () => input.props.onChangeText('Estudiando'));
  await act(async () => save().props.onPress());
  expect(updater).toHaveBeenCalledWith({ customStatus: 'Estudiando' });
  expect(text(view.container)).toContain('Estudiando');
  const edit = view.container.queryAll(
    node => node.type === 'Pressable' && text(node) === 'Editar perfil',
  )[0];
  await act(async () => edit.props.onPress());
  const clear = view.container.queryAll(
    node =>
      node.type === 'TextInput' &&
      node.props.accessibilityLabel === 'Estado personalizado',
  )[0];
  await act(async () => clear.props.onChangeText(''));
  await act(async () => save().props.onPress());
  expect(updater).toHaveBeenLastCalledWith({ customStatus: '' });
  expect(text(view.container)).not.toContain('Estudiando');
});
