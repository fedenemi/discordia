import {
  act,
  createElement,
  type PropsWithChildren,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthError, type PasswordRecoveryAdapter } from '@discordia/shared';

import { RecoveryScreen, ResetPasswordScreen } from './PasswordRecoveryScreen';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { replace } = vi.hoisted(() => ({ replace: vi.fn() }));

vi.mock('expo-router', () => ({
  router: { push: vi.fn(), replace },
}));

vi.mock('react-native', async () => {
  const { nativePresentation } = await import('../../../tests/nativePresentation');
  function host(name: string) {
    return function Host({
      children,
      ...props
    }: PropsWithChildren<Record<string, unknown>>) {
      return createElement(name, props, children);
    };
  }
  return {
    ...nativePresentation,
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    Platform: { OS: 'android' },
    Pressable: ({
      children,
      ...props
    }: {
      children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
    } & Record<string, unknown>) =>
      createElement(
        'Pressable',
        props,
        typeof children === 'function' ? children({ pressed: false }) : children,
      ),
    ScrollView: host('ScrollView'),
    StyleSheet: { create: (styles: unknown) => styles },
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
  };
});

vi.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children, ...props }: PropsWithChildren) =>
    createElement('SafeAreaView', props, children),
}));

const credentials = { resetId: 'reset-1', token: 'secret-token' };

function text(root: TestInstance, value: string) {
  return root
    .queryAll(node => node.type === 'Text')
    .find(node => node.children.join('') === value);
}

function field(root: TestInstance, label: string): TestInstance {
  const target = root
    .queryAll(node => node.type === 'TextInput')
    .find(node => node.props.accessibilityLabel === label);
  if (!target) throw new Error(`Field not found: ${label}`);
  return target;
}

function press(root: TestInstance, label: string) {
  const target = root
    .queryAll(node => typeof node.props.onPress === 'function')
    .find(node => text(node, label));
  const onPress: unknown = target?.props.onPress;
  if (typeof onPress !== 'function') throw new Error(`Button not found: ${label}`);
  onPress();
}

async function render(element: ReactElement): Promise<Root> {
  const view = createRoot({ textComponentTypes: ['Text'] });
  await act(async () => view.render(element));
  return view;
}

async function settle(action: () => void) {
  await act(async () => {
    action();
    await Promise.resolve();
    await Promise.resolve();
  });
}

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('Mobile password recovery', () => {
  it('requests a real link and keeps the accepted outcome generic', async () => {
    vi.useFakeTimers();
    const adapter: PasswordRecoveryAdapter = {
      requestPasswordRecovery: vi.fn().mockResolvedValue(undefined),
      resetPassword: vi.fn(),
    };
    const view = await render(<RecoveryScreen adapter={adapter} />);

    await settle(() =>
      field(view.container, 'Correo electrónico').props.onChangeText('user@example.test'),
    );
    await settle(() => press(view.container, 'Enviar enlace'));

    expect(view.container.queryAll(node => node.type === 'TextInput')).toHaveLength(0);
    expect(text(view.container, 'Enviar enlace')).toBeUndefined();
    await act(async () => vi.advanceTimersByTime(60000));

    expect(adapter.requestPasswordRecovery).toHaveBeenCalledWith('user@example.test');
    expect(
      text(
        view.container,
        'Si existe una cuenta asociada, vas a recibir un enlace para recuperar el acceso.',
      ),
    ).toBeDefined();
    expect(text(view.container, 'Probar enlace de recuperación')).toBeUndefined();
    press(view.container, 'Volver al inicio de sesión');
    expect(replace).toHaveBeenCalledWith('/');
    await act(async () => view.unmount());
  });

  it('submits the deep-link proof and returns to login after success', async () => {
    const adapter: PasswordRecoveryAdapter = {
      requestPasswordRecovery: vi.fn(),
      resetPassword: vi.fn().mockResolvedValue(undefined),
    };
    const view = await render(
      <ResetPasswordScreen adapter={adapter} credentials={credentials} />,
    );

    await settle(() =>
      field(view.container, 'Nueva contraseña').props.onChangeText('Password1'),
    );
    await settle(() =>
      field(view.container, 'Confirmar contraseña').props.onChangeText('Password1'),
    );
    await settle(() => press(view.container, 'Actualizar contraseña'));

    expect(adapter.resetPassword).toHaveBeenCalledWith({
      ...credentials,
      newPassword: 'Password1',
      newPasswordConfirmation: 'Password1',
    });
    expect(text(view.container, 'Tu contraseña fue actualizada.')).toBeDefined();
    press(view.container, 'Iniciar sesión');
    expect(replace).toHaveBeenCalledWith('/');
    await act(async () => view.unmount());
  });

  it('offers a fresh request for missing and expired links', async () => {
    const adapter: PasswordRecoveryAdapter = {
      requestPasswordRecovery: vi.fn(),
      resetPassword: vi
        .fn()
        .mockRejectedValue(
          new AuthError(
            'invalid_recovery_link',
            'El enlace de recuperación no es válido o ya venció.',
          ),
        ),
    };
    const missing = await render(<ResetPasswordScreen adapter={adapter} />);
    expect(text(missing.container, 'Enlace no válido')).toBeDefined();
    press(missing.container, 'Solicitar otro enlace');
    expect(replace).toHaveBeenCalledWith('/recover');
    await act(async () => missing.unmount());
    replace.mockClear();

    const expired = await render(
      <ResetPasswordScreen adapter={adapter} credentials={credentials} />,
    );
    await settle(() =>
      field(expired.container, 'Nueva contraseña').props.onChangeText('Password1'),
    );
    await settle(() =>
      field(expired.container, 'Confirmar contraseña').props.onChangeText('Password1'),
    );
    await settle(() => press(expired.container, 'Actualizar contraseña'));
    expect(
      text(expired.container, 'El enlace de recuperación no es válido o ya venció.'),
    ).toBeDefined();
    press(expired.container, 'Solicitar otro enlace');
    expect(replace).toHaveBeenCalledWith('/recover');
    await act(async () => expired.unmount());
  });
});
