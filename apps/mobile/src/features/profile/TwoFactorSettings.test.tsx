import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type TestInstance } from 'test-renderer';
import { describe, expect, it, vi } from 'vitest';

import type { TwoFactorAdapter } from '@discordia/shared';
import { TwoFactorSettings } from './TwoFactorSettings';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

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
    Pressable: host('Pressable'),
    StyleSheet: { create: (styles: unknown) => styles },
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
  };
});

function adapter(enabled = false): TwoFactorAdapter {
  return {
    read: vi.fn().mockResolvedValue({ enabled }),
    start: vi.fn().mockResolvedValue({
      provisioningUri:
        'otpauth://totp/Discordia%3Aperson%40example.test?secret=JBSWY3DPEHPK3PXP&issuer=Discordia',
      manualKey: 'JBSWY3DPEHPK3PXP',
      expiresAt: '2026-10-22T21:10:00Z',
    }),
    confirm: vi.fn().mockResolvedValue({
      recoveryCodes: ['ABCD-EFGH', 'IJKL-MNOP'],
      confirmedAt: '2026-10-22T21:02:00Z',
    }),
    disable: vi.fn().mockResolvedValue(undefined),
  };
}

function text(root: TestInstance, value: string) {
  return root
    .queryAll(node => node.type === 'Text')
    .find(node => node.children.join('') === value);
}

function button(root: TestInstance, label: string) {
  const target = root
    .queryAll(node => node.type === 'Pressable')
    .find(node => text(node, label));
  if (!target) throw new Error(`Button missing: ${label}`);
  return target;
}

function input(root: TestInstance, label: string) {
  const target = root
    .queryAll(node => node.type === 'TextInput')
    .find(node => node.props.accessibilityLabel === label);
  if (!target) throw new Error(`Input missing: ${label}`);
  return target;
}

async function settle(action?: () => void) {
  await act(async () => {
    action?.();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('Android two-factor settings', () => {
  it('offers QR/manual setup and selectable one-time recovery codes', async () => {
    const service = adapter();
    const view = createRoot({ textComponentTypes: ['Text'] });
    await settle(() =>
      view.render(<TwoFactorSettings adapter={service} sessionKey="user:session" />),
    );
    await settle(() => button(view.container, 'Activar 2FA').props.onPress());
    expect(
      view.container
        .queryAll(node => node.props.accessible === true)
        .find(
          node =>
            node.props.accessibilityLabel ===
            'Código QR para configurar la aplicación autenticadora',
        ),
    ).toBeDefined();
    expect(text(view.container, 'JBSWY3DPEHPK3PXP')?.props.selectable).toBe(true);
    await settle(() =>
      input(view.container, 'Código de seis dígitos').props.onChangeText('123456'),
    );
    await settle(() => button(view.container, 'Confirmar activación').props.onPress());
    expect(text(view.container, 'ABCD-EFGH')?.props.selectable).toBe(true);
    expect(
      text(
        view.container,
        'Se muestran una sola vez. Guardalos ahora fuera de Discordia; cada código sirve para un único acceso.',
      ),
    ).toBeDefined();
    await settle(() => button(view.container, 'Ya los guardé').props.onPress());
    expect(text(view.container, 'Estado: Activa')).toBeDefined();
    await act(async () => view.unmount());
  });

  it('confirms disable with the current password once', async () => {
    let finish!: () => void;
    const service = adapter(true);
    vi.mocked(service.disable).mockImplementation(
      () =>
        new Promise<void>(resolve => {
          finish = resolve;
        }),
    );
    const view = createRoot({ textComponentTypes: ['Text'] });
    await settle(() =>
      view.render(<TwoFactorSettings adapter={service} sessionKey="user:session" />),
    );
    await settle(() => button(view.container, 'Desactivar 2FA').props.onPress());
    await settle(() =>
      input(view.container, 'Contraseña actual para desactivar 2FA').props.onChangeText(
        'current-password',
      ),
    );
    const confirm = button(view.container, 'Desactivar 2FA');
    await settle(() => {
      confirm.props.onPress();
      confirm.props.onPress();
    });
    expect(service.disable).toHaveBeenCalledOnce();
    finish();
    await settle();
    expect(text(view.container, 'Estado: Desactivada')).toBeDefined();
    await act(async () => view.unmount());
  });
});
