import {
  act,
  createElement,
  useImperativeHandle,
  type Ref,
  type PropsWithChildren,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  AuthError,
  GoogleLoginError,
  PinAccessError,
  TwoFactorError,
  clearActiveSession,
} from '@discordia/shared';

import { AuthScreen } from './AuthScreen';
import { RegisterScreen } from './RegisterScreen';
import {
  RegistrationEnergyProvider,
  useRegistrationDashboardReveal,
} from './RegistrationEnergy';
import { MotionStack } from '../../components/ui/MotionStack';
import {
  clearNativeInvitation,
  rememberNativeInvitation,
} from '../../core/nativeInvitation';
import { router } from 'expo-router';
import { MotionPreference } from '../../components/ui/motion';

const motionEvents = vi.hoisted(() => ({
  change: undefined as ((enabled: boolean) => void) | undefined,
  back: undefined as (() => boolean) | undefined,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('expo-router', () => ({
  router: { push: vi.fn(), replace: vi.fn() },
  Stack: Object.assign(
    ({ children, ...props }: PropsWithChildren<Record<string, unknown>>) =>
      createElement('Stack', props, children),
    { Screen: (props: Record<string, unknown>) => createElement('StackScreen', props) },
  ),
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
    Keyboard: { dismiss: vi.fn() },
    AccessibilityInfo: {
      addEventListener: vi.fn((event: string, handler: (enabled: boolean) => void) => {
        if (event === 'reduceMotionChanged') motionEvents.change = handler;
        return { remove: vi.fn() };
      }),
      announceForAccessibility: vi.fn(),
    },
    BackHandler: {
      addEventListener: (_event: string, listener: () => boolean) => {
        motionEvents.back = listener;
        return {
          remove: () => {
            motionEvents.back = undefined;
          },
        };
      },
    },
    useWindowDimensions: () => ({ width: 400, height: 800 }),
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
    View: function NativeView({
      children,
      ref,
      ...props
    }: PropsWithChildren<{
      ref?: Ref<{
        measureInWindow: (
          callback: (x: number, y: number, width: number, height: number) => void,
        ) => void;
      }>;
    }>) {
      useImperativeHandle(ref, () => ({
        measureInWindow: callback => callback(0, 0, 320, 56),
      }));
      return createElement('View', props, children);
    },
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
  clearNativeInvitation();
  clearActiveSession();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function PresentationProbe() {
  return createElement('PresentationState', useRegistrationDashboardReveal());
}
const presentation = (view: Root) =>
  view.container.queryAll(node => node.type === 'PresentationState')[0].props;
const homeAnimation = (view: Root) =>
  view.container.queryAll(node => node.type === 'StackScreen')[0].props.options.animation;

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

  it('offers PIN first only when SecureStore returns a valid local account', async () => {
    const loginWithPin = vi.fn().mockResolvedValue({
      email: 'pin@example.test',
      displayName: 'PIN user',
    });
    const view = await render(
      <AuthScreen
        login={vi.fn()}
        loginWithPin={loginWithPin}
        readPinAccount={vi.fn().mockResolvedValue({
          userId: '00000000-0000-4000-8000-000000000001',
          user: { email: 'pin@example.test', displayName: 'PIN user' },
        })}
      />,
    );
    await settle(() => {});

    expect(field(view.container, 'PIN de acceso').props.keyboardType).toBe('number-pad');
    expect(field(view.container, 'PIN de acceso').props.maxLength).toBe(64);
    expect(
      text(view.container, 'Acceso vinculado para PIN user (pin@example.test).'),
    ).toBeDefined();
    await settle(() =>
      field(view.container, 'PIN de acceso').props.onChangeText('123456'),
    );
    await settle(() => press(view.container, 'Ingresar con PIN'));

    expect(loginWithPin).toHaveBeenCalledWith('123456');
    expect(router.replace).toHaveBeenCalled();
    await act(async () => view.unmount());
  });

  it('uses full login when there is no local PIN credential', async () => {
    const view = await render(
      <AuthScreen
        login={vi.fn()}
        loginWithPin={vi.fn()}
        readPinAccount={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    await settle(() => {});

    expect(field(view.container, 'Correo electrónico')).toBeDefined();
    expect(
      view.container
        .queryAll(node => node.type === 'TextInput')
        .find(node => node.props.accessibilityLabel === 'PIN de acceso'),
    ).toBeUndefined();
    await act(async () => view.unmount());
  });

  it('falls back to full login when SecureStore cannot be read', async () => {
    const view = await render(
      <AuthScreen
        login={vi.fn()}
        loginWithPin={vi.fn()}
        readPinAccount={vi.fn().mockRejectedValue(new Error('keystore failed'))}
      />,
    );
    await settle(() => {});

    expect(field(view.container, 'Correo electrónico')).toBeDefined();
    expect(
      text(
        view.container,
        'No pudimos acceder a la vinculación segura. Ingresá con correo y contraseña.',
      ),
    ).toBeDefined();
    await act(async () => view.unmount());
  });

  it('shows Users lock time and keeps email/password available', async () => {
    const retryAt = '2026-10-21T18:30:00Z';
    const view = await render(
      <AuthScreen
        login={vi.fn()}
        loginWithPin={vi
          .fn()
          .mockRejectedValue(
            new PinAccessError(
              'pin_temporarily_locked',
              'El acceso por PIN está bloqueado temporalmente.',
              retryAt,
            ),
          )}
        readPinAccount={vi.fn().mockResolvedValue({
          userId: '00000000-0000-4000-8000-000000000001',
          user: { email: 'pin@example.test', displayName: 'PIN user' },
        })}
      />,
    );
    await settle(() => {});
    await settle(() =>
      field(view.container, 'PIN de acceso').props.onChangeText('000000'),
    );
    await settle(() => press(view.container, 'Ingresar con PIN'));

    expect(
      text(view.container, 'El acceso por PIN está bloqueado temporalmente.'),
    ).toBeDefined();
    expect(field(view.container, 'PIN de acceso').props.editable).toBe(false);
    await settle(() => press(view.container, 'Usar correo y contraseña'));
    expect(field(view.container, 'Correo electrónico')).toBeDefined();
    await act(async () => view.unmount());
  });

  it('forgets the local credential only after explicit confirmation by action', async () => {
    const clearPinCredential = vi.fn().mockResolvedValue(undefined);
    const view = await render(
      <AuthScreen
        clearPinCredential={clearPinCredential}
        login={vi.fn()}
        loginWithPin={vi.fn()}
        readPinAccount={vi.fn().mockResolvedValue({
          userId: '00000000-0000-4000-8000-000000000001',
          user: { email: 'pin@example.test', displayName: 'PIN user' },
        })}
      />,
    );
    await settle(() => {});
    await settle(() =>
      press(view.container, 'Olvidar acceso por PIN en este dispositivo'),
    );

    expect(clearPinCredential).toHaveBeenCalledOnce();
    expect(field(view.container, 'Correo electrónico')).toBeDefined();
    expect(text(view.container, 'Usar PIN para PIN user')).toBeUndefined();
    await act(async () => view.unmount());
  });
});

function registrationButton(root: TestInstance) {
  const button = root
    .queryAll(node => node.type === 'Pressable')
    .find(
      node =>
        node.props.accessibilityRole === 'button' &&
        node.props.accessibilityLabel === 'Crear cuenta',
    );
  if (!button) throw new Error('Registration button missing');
  return button;
}
async function fillRegistration(root: TestInstance) {
  await settle(() => {
    field(root, 'Nombre de usuario').props.onChangeText('New Person');
    field(root, 'Correo electrónico').props.onChangeText('new@example.test');
    field(root, 'Contraseña').props.onChangeText('Password1');
    field(root, 'Confirmar contraseña').props.onChangeText('Password1');
  });
}

describe('Mobile registration energy interaction', () => {
  it('requires valid data, retains failure and disables retry until a real edit', async () => {
    const register = vi
      .fn()
      .mockRejectedValue(
        new AuthError('email_in_use', 'Este correo ya está registrado.'),
      );
    const view = await render(<RegisterScreen register={register} />);
    expect(registrationButton(view.container).props.disabled).toBe(true);
    await fillRegistration(view.container);
    expect(registrationButton(view.container).props.disabled).toBe(false);
    await settle(() => registrationButton(view.container).props.onPress());
    expect(register).toHaveBeenCalledOnce();
    expect(text(view.container, 'Este correo ya está registrado.')).toBeDefined();
    expect(registrationButton(view.container).props.disabled).toBe(true);
    await settle(() => registrationButton(view.container).props.onPress());
    expect(register).toHaveBeenCalledOnce();
    await settle(() =>
      field(view.container, 'Nombre de usuario').props.onChangeText('New Person'),
    );
    expect(registrationButton(view.container).props.disabled).toBe(true);
    await settle(() =>
      field(view.container, 'Nombre de usuario').props.onChangeText('Edited Person'),
    );
    expect(registrationButton(view.container).props.disabled).toBe(false);
    expect(field(view.container, 'Contraseña').props.value).toBe('Password1');
    await act(async () => view.unmount());
  });

  it('reveals the normal authenticated destination during the covering wave', async () => {
    vi.useFakeTimers();
    const register = vi
      .fn()
      .mockResolvedValue({ email: 'new@example.test', displayName: 'New Person' });
    const view = await render(
      <RegistrationEnergyProvider>
        <RegisterScreen register={register} />
        <PresentationProbe />
        <MotionStack />
      </RegistrationEnergyProvider>,
    );
    await fillRegistration(view.container);
    await settle(() => registrationButton(view.container).props.onPress());
    expect(register).toHaveBeenCalledOnce();
    expect(presentation(view).phase).toBe('waiting');
    expect(homeAnimation(view)).toBe('none');
    expect(
      view.container.queryAll(node => node.type === 'Stack')[0].props.screenOptions
        .animation,
    ).toBe('slide_from_right');
    expect(router.replace).not.toHaveBeenCalled();
    expect(text(view.container, 'Cuenta creada. Entrando a tu comunidad…')).toBeDefined();
    await act(async () => vi.advanceTimersByTime(1599));
    expect(router.replace).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(1));
    expect(router.replace).toHaveBeenCalledExactlyOnceWith('/home');
    await act(async () => vi.advanceTimersByTime(300));
    expect(homeAnimation(view)).toBe('slide_from_right');
    await act(async () => vi.advanceTimersByTime(500));
    expect(presentation(view).phase).toBe('assembling');
    await act(async () => vi.advanceTimersByTime(400));
    expect(
      text(view.container, 'Cuenta creada. Entrando a tu comunidad…'),
    ).toBeUndefined();
    expect(motionEvents.back?.()).toBe(true);
    expect(
      view.container.queryAll(
        node =>
          node.type === 'View' &&
          node.props.importantForAccessibility === 'no-hide-descendants' &&
          node.props.pointerEvents === 'none',
      ).length,
    ).toBeGreaterThan(0);
    await act(async () => vi.advanceTimersByTime(600));
    expect(presentation(view).phase).toBe('complete');
    expect(motionEvents.back).toBeUndefined();
    expect(router.replace).toHaveBeenCalledOnce();
    await act(async () => view.unmount());
  });

  it('keeps invitation routing and its normal slide without saving a dashboard reveal', async () => {
    vi.useFakeTimers();
    rememberNativeInvitation(`discordia://invite#token=${'a'.repeat(43)}`);
    const view = await render(
      <RegistrationEnergyProvider>
        <RegisterScreen
          register={vi
            .fn()
            .mockResolvedValue({ email: 'new@example.test', displayName: 'New Person' })}
        />
        <PresentationProbe />
        <MotionStack />
      </RegistrationEnergyProvider>,
    );
    await fillRegistration(view.container);
    await settle(() => registrationButton(view.container).props.onPress());
    expect(presentation(view).phase).toBe('idle');
    expect(homeAnimation(view)).toBe('slide_from_right');
    await act(async () => vi.advanceTimersByTime(3400));
    expect(router.replace).toHaveBeenCalledExactlyOnceWith('/invite');
    expect(presentation(view).phase).toBe('idle');
    await act(async () => view.unmount());
  });

  it('retires a one-time arrival on interruption and clears timers on unmount', async () => {
    vi.useFakeTimers();
    const view = await render(
      <RegistrationEnergyProvider>
        <RegisterScreen
          register={vi
            .fn()
            .mockResolvedValue({ email: 'new@example.test', displayName: 'New Person' })}
        />
        <PresentationProbe />
        <MotionStack />
      </RegistrationEnergyProvider>,
    );
    await fillRegistration(view.container);
    await settle(() => registrationButton(view.container).props.onPress());
    await act(async () => presentation(view).cancel());
    await act(async () => vi.advanceTimersByTime(4000));
    expect(router.replace).not.toHaveBeenCalled();
    expect(presentation(view).phase).toBe('idle');
    expect(homeAnimation(view)).toBe('slide_from_right');
    await act(async () => view.unmount());
    expect(vi.getTimerCount()).toBe(0);
  });
});

it.each([0, 2600])(
  'cancels native registration motion when reduced motion is enabled at %i ms',
  async elapsed => {
    vi.useFakeTimers();
    const view = await render(
      <MotionPreference>
        <RegistrationEnergyProvider>
          <RegisterScreen
            register={vi.fn().mockResolvedValue({
              email: 'new@example.test',
              displayName: 'New Person',
            })}
          />
          <PresentationProbe />
          <MotionStack />
        </RegistrationEnergyProvider>
      </MotionPreference>,
    );
    await fillRegistration(view.container);
    await settle(() => registrationButton(view.container).props.onPress());
    await act(async () => vi.advanceTimersByTime(elapsed));
    const listener = motionEvents.change;
    if (!listener) throw new Error('Reduced motion listener missing');
    await act(async () => listener(true));
    await act(async () => vi.advanceTimersByTime(0));
    expect(router.replace).toHaveBeenCalledExactlyOnceWith('/home');
    expect(presentation(view).phase).toBe('idle');
    expect(homeAnimation(view)).toBe('none');
    expect(
      text(view.container, 'Cuenta creada. Entrando a tu comunidad…'),
    ).toBeUndefined();
    await act(async () => vi.advanceTimersByTime(3000));
    expect(router.replace).toHaveBeenCalledOnce();
    await act(async () => view.unmount());
  },
);

it('confirms a first Google link on Android without calling password login', async () => {
  const login = vi.fn();
  const google = vi
    .fn()
    .mockRejectedValueOnce(new GoogleLoginError('link_required'))
    .mockResolvedValueOnce({ email: 'learner@gmail.com', displayName: 'Learner' });
  const view = await render(<AuthScreen login={login} googleLogin={google} />);
  await settle(() => press(view.container, 'Continuar con Google'));
  expect(
    text(
      view.container,
      'Confirmá tu contraseña de Discordia para vincular esta cuenta.',
    ),
  ).toBeDefined();
  await settle(() =>
    field(view.container, 'Contraseña').props.onChangeText('own-password'),
  );
  await settle(() => press(view.container, 'Confirmar vínculo con mi contraseña'));
  expect(google.mock.calls[1][0].linkPassword).toBe('own-password');
  expect(login).not.toHaveBeenCalled();
  expect(router.replace).toHaveBeenCalledWith('/home');
  await act(async () => view.unmount());
});

it('retires the Android Google attempt when route focus is lost', async () => {
  let finish!: (value: { email: string; displayName: string }) => void;
  const google = vi.fn().mockImplementation(
    () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  );
  const view = await render(<AuthScreen login={vi.fn()} googleLogin={google} />);
  await settle(() => press(view.container, 'Continuar con Google'));
  await act(async () =>
    view.render(<AuthScreen login={vi.fn()} googleLogin={google} active={false} />),
  );
  expect(google.mock.calls[0][0].signal.aborted).toBe(true);
  await settle(() => finish({ email: 'late@gmail.com', displayName: 'Late' }));
  expect(router.replace).not.toHaveBeenCalled();
  await act(async () => view.unmount());
});

it('keeps Android login pending until the TOTP challenge succeeds', async () => {
  const complete = vi
    .fn()
    .mockRejectedValueOnce(new TwoFactorError('invalid_code', 'Código incorrecto'))
    .mockResolvedValue({
      email: 'person@example.test',
      displayName: 'Person',
    });
  const login = vi.fn().mockResolvedValue({
    kind: 'two_factor_required',
    expiresAt: '2026-10-22T21:05:00Z',
    complete,
  });
  const view = await render(<AuthScreen login={login} />);
  await settle(() =>
    field(view.container, 'Correo electrónico').props.onChangeText('person@example.test'),
  );
  await settle(() =>
    field(view.container, 'Contraseña').props.onChangeText('correct-password'),
  );
  await settle(() => press(view.container, 'Iniciar sesión'));

  expect(field(view.container, 'Código de seis dígitos')).toBeDefined();
  expect(router.replace).not.toHaveBeenCalled();
  await settle(() =>
    field(view.container, 'Código de seis dígitos').props.onChangeText('000000'),
  );
  await settle(() => press(view.container, 'Verificar y entrar'));
  expect(text(view.container, 'Código incorrecto')).toBeDefined();
  expect(router.replace).not.toHaveBeenCalled();

  await settle(() =>
    field(view.container, 'Código de seis dígitos').props.onChangeText('123456'),
  );
  await settle(() => press(view.container, 'Verificar y entrar'));
  expect(complete).toHaveBeenCalledTimes(2);
  expect(router.replace).toHaveBeenCalledWith('/home');
  await act(async () => view.unmount());
});

it('offers recovery login advice and can discard the Android challenge', async () => {
  const complete = vi.fn().mockResolvedValue({
    email: 'person@example.test',
    displayName: 'Person',
  });
  const login = vi.fn().mockResolvedValue({
    kind: 'two_factor_required',
    expiresAt: '2026-10-22T21:05:00Z',
    complete,
  });
  const view = await render(<AuthScreen login={login} />);
  await settle(() =>
    field(view.container, 'Correo electrónico').props.onChangeText('person@example.test'),
  );
  await settle(() =>
    field(view.container, 'Contraseña').props.onChangeText('correct-password'),
  );
  await settle(() => press(view.container, 'Iniciar sesión'));
  await settle(() => press(view.container, 'Código de recuperación'));
  await settle(() =>
    field(view.container, 'Código de recuperación').props.onChangeText('ABCD-EFGH'),
  );
  await settle(() => press(view.container, 'Verificar y entrar'));
  expect(
    text(
      view.container,
      'Ese código ya no sirve. Guardá los restantes y considerá renovar tu configuración 2FA desde Seguridad.',
    ),
  ).toBeDefined();
  expect(router.replace).not.toHaveBeenCalled();
  await settle(() => press(view.container, 'Continuar'));
  expect(router.replace).toHaveBeenCalledWith('/home');
  await act(async () => view.unmount());

  const cancelled = await render(<AuthScreen login={login} />);
  await settle(() =>
    field(cancelled.container, 'Correo electrónico').props.onChangeText(
      'person@example.test',
    ),
  );
  await settle(() =>
    field(cancelled.container, 'Contraseña').props.onChangeText('correct-password'),
  );
  await settle(() => press(cancelled.container, 'Iniciar sesión'));
  await settle(() => press(cancelled.container, 'Volver al ingreso con contraseña'));
  expect(field(cancelled.container, 'Contraseña').props.value).toBe('');
  await act(async () => cancelled.unmount());
});
