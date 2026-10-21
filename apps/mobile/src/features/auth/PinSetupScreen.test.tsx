import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PinAccessError } from '@discordia/shared';

import { PinSetupScreen } from './PinSetupScreen';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('react-native', async () => {
  const { nativePresentation } = await import('../../../tests/nativePresentation');
  return {
    ...nativePresentation,
    Pressable: ({ children, ...props }: PropsWithChildren<Record<string, unknown>>) =>
      createElement('Pressable', props, children),
  };
});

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
  if (!target) throw new Error(`Button not found: ${label}`);
  target.props.onPress();
}

async function render(enroll = vi.fn(), back = vi.fn()): Promise<Root> {
  const view = createRoot({ textComponentTypes: ['Text'] });
  await act(async () => view.render(<PinSetupScreen enroll={enroll} back={back} />));
  return view;
}

async function settle(action: () => void) {
  await act(async () => {
    action();
    await Promise.resolve();
    await Promise.resolve();
  });
}

afterEach(() => vi.clearAllMocks());

describe('Mobile PIN setup', () => {
  it('uses bounded secure numeric fields with distinct accessible labels', async () => {
    const view = await render();

    expect(field(view.container, 'PIN').props.keyboardType).toBe('number-pad');
    expect(field(view.container, 'PIN').props.secureTextEntry).toBe(true);
    expect(field(view.container, 'PIN').props.maxLength).toBe(64);
    expect(field(view.container, 'Confirmar PIN').props.keyboardType).toBe('number-pad');
    await act(async () => view.unmount());
  });

  it('rejects nonnumeric, short and mismatched values locally', async () => {
    const enroll = vi.fn();
    const view = await render(enroll);
    await settle(() => {
      field(view.container, 'PIN').props.onChangeText('12a45');
      field(view.container, 'Confirmar PIN').props.onChangeText('12a46');
    });
    await settle(() => press(view.container, 'Configurar PIN'));

    expect(text(view.container, 'El PIN debe contener solo números.')).toBeDefined();
    expect(text(view.container, 'Los PIN no coinciden.')).toBeDefined();
    expect(enroll).not.toHaveBeenCalled();

    await settle(() => {
      field(view.container, 'PIN').props.onChangeText('12345');
      field(view.container, 'Confirmar PIN').props.onChangeText('12345');
    });
    await settle(() => press(view.container, 'Configurar PIN'));
    expect(text(view.container, 'Usá entre 6 y 64 dígitos.')).toBeDefined();
    await act(async () => view.unmount());
  });

  it('blocks duplicate requests and confirms only an acknowledged enrollment', async () => {
    let finish!: () => void;
    const enroll = vi.fn(
      () =>
        new Promise(resolve => {
          finish = () =>
            resolve({
              userId: '00000000-0000-4000-8000-000000000001',
              user: { email: 'pin@example.test', displayName: 'PIN user' },
            });
        }),
    );
    const view = await render(enroll);
    await settle(() => {
      field(view.container, 'PIN').props.onChangeText('123456');
      field(view.container, 'Confirmar PIN').props.onChangeText('123456');
    });
    await settle(() => {
      press(view.container, 'Configurar PIN');
      press(view.container, 'Configurar PIN');
    });
    expect(enroll).toHaveBeenCalledTimes(1);

    await act(async () => finish());
    expect(text(view.container, 'PIN configurado')).toBeDefined();
    expect(
      text(
        view.container,
        'La vinculación quedó guardada de forma segura en este dispositivo.',
      ),
    ).toBeDefined();
    await act(async () => view.unmount());
  });

  it('does not claim success after an uncertain response and allows cancellation', async () => {
    const back = vi.fn();
    const enroll = vi
      .fn()
      .mockRejectedValue(
        new PinAccessError('request_uncertain', 'No pudimos confirmar el cambio.'),
      );
    const view = await render(enroll, back);
    await settle(() => {
      field(view.container, 'PIN').props.onChangeText('123456');
      field(view.container, 'Confirmar PIN').props.onChangeText('123456');
    });
    await settle(() => press(view.container, 'Configurar PIN'));

    expect(text(view.container, 'No pudimos confirmar el cambio.')).toBeDefined();
    expect(text(view.container, 'PIN configurado')).toBeUndefined();
    const cancel = view.container
      .queryAll(node => node.props.onPress === back)
      .find(node => node.props.accessibilityRole === 'button');
    if (!cancel) throw new Error('Cancel button missing');
    await settle(() => cancel.props.onPress());
    expect(back).toHaveBeenCalledOnce();
    await act(async () => view.unmount());
  });
});
