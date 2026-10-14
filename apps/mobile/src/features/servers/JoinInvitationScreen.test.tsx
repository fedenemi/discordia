import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type TestInstance } from 'test-renderer';
import { expect, it, vi } from 'vitest';
import { InvitationJoinError, type InvitationJoin } from '@discordia/shared';

import { JoinInvitationScreen } from './JoinInvitationScreen';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('react-native', () => ({
  Text: ({ children, ...props }: PropsWithChildren<Record<string, unknown>>) =>
    createElement('Text', props, children),
  View: ({ children, ...props }: PropsWithChildren<Record<string, unknown>>) =>
    createElement('View', props, children),
  StyleSheet: { create: (styles: unknown) => styles },
}));
vi.mock('../auth/components/AuthLayout', () => ({
  AuthLayout: ({ children, ...props }: PropsWithChildren<Record<string, unknown>>) =>
    createElement('Layout', props, children),
}));
vi.mock('../auth/components/AuthControls', () => ({
  PrimaryButton: ({ children, ...props }: PropsWithChildren<Record<string, unknown>>) =>
    createElement('Button', props, children),
  TextLink: ({ children, ...props }: PropsWithChildren<Record<string, unknown>>) =>
    createElement('Button', props, children),
  StatusMessage: ({ children }: PropsWithChildren) =>
    createElement('Alert', {}, children),
}));

function press(root: TestInstance, label: string) {
  const button = root
    .queryAll(node => node.type === 'Button')
    .find(node => node.children.join('') === label);
  if (!button) throw new Error(`Missing button: ${label}`);
  (button.props.onPress as () => void)();
}

const token = 'a'.repeat(43);
const serverId = '71ee01ef-ea66-4631-aa56-e8ffdc9ca65c';

it.each([true, false])(
  'requires login and confirmation before redeeming (joined=%s)',
  async joined => {
    const redeem = vi.fn().mockResolvedValue({ serverId, joined });
    const onJoined = vi.fn();
    const onLogin = vi.fn();
    const view = createRoot();
    const props = {
      token,
      redeem,
      onJoined,
      onLogin,
      onRegister: vi.fn(),
      onSessionExpired: vi.fn(),
      onCancel: vi.fn(),
    };
    await act(async () => view.render(<JoinInvitationScreen {...props} />));
    expect(redeem).not.toHaveBeenCalled();
    await act(async () => press(view.container, 'Iniciar sesión'));
    expect(onLogin).toHaveBeenCalledOnce();
    await act(async () =>
      view.render(<JoinInvitationScreen {...props} loginKey="user:login" />),
    );
    expect(redeem).not.toHaveBeenCalled();
    await act(async () => press(view.container, 'Confirmar ingreso'));
    expect(redeem).toHaveBeenCalledWith(token, expect.any(AbortSignal));
    expect(onJoined).toHaveBeenCalledWith(serverId);
    await act(async () => view.unmount());
  },
);

it('shows the same safe rejection for an unavailable invitation', async () => {
  const redeem = vi.fn().mockRejectedValue(new InvitationJoinError('unavailable'));
  const view = createRoot();
  await act(async () =>
    view.render(
      <JoinInvitationScreen
        token={token}
        loginKey="user:login"
        redeem={redeem}
        onJoined={vi.fn()}
        onCancel={vi.fn()}
        onLogin={vi.fn()}
        onRegister={vi.fn()}
        onSessionExpired={vi.fn()}
      />,
    ),
  );
  await act(async () => press(view.container, 'Confirmar ingreso'));
  const alert = view.container.queryAll(node => node.type === 'Alert')[0];
  expect(alert.children.join('')).toContain('La invitación no está disponible');
  await act(async () => view.unmount());
});

it.each(['unmount', 'logout', 'replacement'] as const)(
  'blocks duplicate confirmation and ignores a late join after %s',
  async retirement => {
    let finish!: (result: InvitationJoin) => void;
    const redeem = vi.fn().mockImplementation(
      () =>
        new Promise<InvitationJoin>(resolve => {
          finish = resolve;
        }),
    );
    const onJoined = vi.fn();
    const props = {
      token,
      loginKey: 'user:login',
      redeem,
      onJoined,
      onCancel: vi.fn(),
      onLogin: vi.fn(),
      onRegister: vi.fn(),
      onSessionExpired: vi.fn(),
    };
    const view = createRoot();
    await act(async () => view.render(<JoinInvitationScreen {...props} />));
    expect(redeem).not.toHaveBeenCalled();
    await act(async () => {
      press(view.container, 'Confirmar ingreso');
      press(view.container, 'Confirmar ingreso');
    });
    expect(redeem).toHaveBeenCalledOnce();
    const signal = redeem.mock.calls[0][1] as AbortSignal;
    await act(async () => {
      if (retirement === 'unmount') view.unmount();
      else
        view.render(
          <JoinInvitationScreen
            {...props}
            loginKey={retirement === 'logout' ? undefined : 'user:new-login'}
          />,
        );
    });
    expect(signal.aborted).toBe(true);
    await act(async () => finish({ serverId, joined: true }));
    expect(onJoined).not.toHaveBeenCalled();
    if (retirement !== 'unmount') await act(async () => view.unmount());
  },
);
