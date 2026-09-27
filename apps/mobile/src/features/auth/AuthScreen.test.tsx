import {
  act,
  createElement,
  type PropsWithChildren,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthError, clearActiveSession } from '@discordia/shared';

import { AuthScreen } from './AuthScreen';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('expo-router', () => ({
  router: { push: vi.fn(), replace: vi.fn() },
}));

vi.mock('react-native', () => {
  function host(name: string) {
    return function Host({
      children,
      ...props
    }: PropsWithChildren<Record<string, unknown>>) {
      return createElement(name, props, children);
    };
  }
  return {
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

function field(root: TestInstance, label: string): TestInstance {
  const target = root
    .queryAll(node => node.type === 'TextInput')
    .find(node => node.props.accessibilityLabel === label);
  if (!target) throw new Error(`Field not found: ${label}`);
  return target;
}

function text(root: TestInstance, value: string) {
  return root
    .queryAll(node => node.type === 'Text')
    .find(node => node.children.join('') === value);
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
  clearActiveSession();
  vi.clearAllMocks();
});

describe('Mobile login screen', () => {
  it('starts empty and validates untouched fields without calling login', async () => {
    const login = vi.fn();
    const view = await render(<AuthScreen login={login} />);

    expect(field(view.container, 'Correo electrónico').props.value === '').toBe(true);
    expect(field(view.container, 'Contraseña').props.value === '').toBe(true);

    await settle(() => press(view.container, 'Iniciar sesión'));

    expect(text(view.container, 'Ingresá tu correo electrónico.')).toBeDefined();
    expect(text(view.container, 'Ingresá tu contraseña.')).toBeDefined();
    expect(login).not.toHaveBeenCalled();
    await act(async () => view.unmount());
  });

  it('retains entered values after a failed login and allows correction', async () => {
    const login = vi
      .fn()
      .mockRejectedValueOnce(
        new AuthError('invalid_credentials', 'Credenciales incorrectas'),
      )
      .mockResolvedValue({
        email: 'person@example.test',
        displayName: 'Test User',
      });
    const view = await render(<AuthScreen login={login} />);

    await settle(() =>
      field(view.container, 'Correo electrónico').props.onChangeText(
        'person@example.test',
      ),
    );
    await settle(() =>
      field(view.container, 'Contraseña').props.onChangeText('first-password'),
    );
    await settle(() => press(view.container, 'Iniciar sesión'));

    expect(text(view.container, 'Credenciales incorrectas')).toBeDefined();
    expect(
      field(view.container, 'Correo electrónico').props.value === 'person@example.test',
    ).toBe(true);
    expect(field(view.container, 'Contraseña').props.value === 'first-password').toBe(
      true,
    );

    await settle(() =>
      field(view.container, 'Contraseña').props.onChangeText('corrected-password'),
    );
    await settle(() => press(view.container, 'Iniciar sesión'));

    expect(login).toHaveBeenCalledTimes(2);
    expect(login.mock.calls[1]?.[0]?.email === 'person@example.test').toBe(true);
    expect(login.mock.calls[1]?.[0]?.password === 'corrected-password').toBe(true);
    await act(async () => view.unmount());
  });
});
