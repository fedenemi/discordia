import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Share } from 'react-native';
import {
  clearActiveSession,
  InvitationError,
  setActiveSession,
  type InvitationsAdapter,
} from '@discordia/shared';

import { InvitationsPanel } from './InvitationsPanel';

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
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    Share: {
      dismissedAction: 'dismissedAction',
      sharedAction: 'sharedAction',
      share: vi.fn(async () => ({ action: 'sharedAction' })),
    },
    StyleSheet: { create: (styles: unknown) => styles },
  };
});

vi.mock('../../core/mobileInvitationsAdapter', () => ({
  mobileInvitationsAdapter: {},
}));

const invitation = {
  id: '11111111-1111-4111-8111-111111111111',
  serverId: 'server-1',
  createdByUserId: '22222222-2222-4222-8222-222222222222',
  createdAt: '2026-09-23T18:00:00Z',
  expiresAt: '2026-09-30T18:00:00Z',
  maxUses: null,
  useCount: 0,
  revokedAt: null,
} as const;
const inviteUrl = `https://example.test/invite#token=${'a'.repeat(43)}`;

function authenticate() {
  setActiveSession({
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2026-09-23T18:15:00Z',
    sessionExpiresAt: '2026-09-30T18:00:00Z',
    identity: {
      userId: invitation.createdByUserId,
      sessionId: '33333333-3333-4333-8333-333333333333',
      isStaff: false,
    },
  });
}

function text(root: TestInstance, value: string) {
  return root
    .queryAll(node => node.type === 'Text')
    .find(node => node.children.join('') === value);
}

function press(root: TestInstance, label: string) {
  const target = root
    .queryAll(node => typeof node.props.onPress === 'function')
    .find(node => node.props.accessibilityLabel === label || text(node, label));
  const onPress: unknown = target?.props.onPress;
  if (typeof onPress !== 'function') throw new Error(`Button not found: ${label}`);
  onPress();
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

describe('Mobile invitation management', () => {
  it('keeps a listed invitation after failed revocation and removes it after confirmation', async () => {
    authenticate();
    let listed = [invitation];
    let revokeAttempts = 0;
    const adapter: InvitationsAdapter = {
      list: vi.fn(async () => ({ invitations: listed, nextCursor: null })),
      create: vi.fn(),
      revoke: vi.fn(async () => {
        if (++revokeAttempts === 1) throw new InvitationError('network_error');
        listed = [];
      }),
    };
    const view: Root = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => {
      view.render(<InvitationsPanel serverId="server-1" adapter={adapter} />);
    });

    expect(adapter.list).toHaveBeenCalledWith('server-1', null, expect.any(AbortSignal));
    expect(text(view.container, 'Invitación 11111111')).toBeDefined();

    await settle(() => press(view.container, 'Invitación 11111111'));
    await settle(() => press(view.container, 'Revocar invitación 11111111'));
    await settle(() => press(view.container, 'Confirmar revocación'));
    expect(adapter.revoke).toHaveBeenCalledTimes(1);
    expect(text(view.container, 'Invitación 11111111')).toBeDefined();

    await settle(() => press(view.container, 'Confirmar revocación'));
    expect(adapter.revoke).toHaveBeenCalledTimes(2);
    expect(adapter.revoke).toHaveBeenCalledWith(
      'server-1',
      invitation.id,
      expect.any(AbortSignal),
    );
    expect(text(view.container, 'Invitación 11111111')).toBeUndefined();
    expect(
      text(
        view.container,
        'Invitación revocada. El enlace ya no permite nuevos ingresos.',
      ),
    ).toBeDefined();

    await act(async () => view.unmount());
  });

  it('creates, shares, and revokes a one-time invitation link', async () => {
    authenticate();
    const adapter: InvitationsAdapter = {
      list: vi.fn(async () => ({ invitations: [], nextCursor: null })),
      create: vi.fn(async () => ({ invitation, inviteUrl })),
      revoke: vi.fn(async () => undefined),
    };
    const view: Root = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => {
      view.render(<InvitationsPanel serverId="server-1" adapter={adapter} />);
    });

    await settle(() => press(view.container, 'Crear invitación'));
    await settle(() => press(view.container, 'Crear invitación'));

    expect(adapter.create).toHaveBeenCalledOnce();
    expect(adapter.create).toHaveBeenCalledWith(
      'server-1',
      expect.objectContaining({ expiresAt: expect.any(String), maxUses: null }),
      expect.any(AbortSignal),
    );
    expect(text(view.container, inviteUrl)).toBeDefined();

    await settle(() => press(view.container, 'Compartir enlace'));
    expect(Share.share).toHaveBeenCalledWith(
      { message: inviteUrl, title: 'Invitación a Discordia' },
      { dialogTitle: 'Compartir invitación' },
    );

    await settle(() => press(view.container, 'Revocar invitación 11111111'));
    await settle(() => press(view.container, 'Confirmar revocación'));
    expect(adapter.revoke).toHaveBeenCalledWith(
      'server-1',
      invitation.id,
      expect.any(AbortSignal),
    );
    expect(text(view.container, inviteUrl)).toBeUndefined();
    expect(
      text(
        view.container,
        'Invitación revocada. El enlace ya no permite nuevos ingresos.',
      ),
    ).toBeDefined();

    await act(async () => view.unmount());
  });

  it('shows the non-discoverable permission message and hides creation', async () => {
    authenticate();
    const adapter: InvitationsAdapter = {
      list: vi.fn(async () => {
        throw new InvitationError('unavailable');
      }),
      create: vi.fn(),
      revoke: vi.fn(),
    };
    const view: Root = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => {
      view.render(<InvitationsPanel serverId="server-1" adapter={adapter} />);
    });

    expect(
      text(
        view.container,
        'Las invitaciones no están disponibles o no tenés permiso para administrarlas.',
      ),
    ).toBeDefined();
    expect(text(view.container, 'Crear una invitación')).toBeUndefined();
    expect(adapter.create).not.toHaveBeenCalled();

    await act(async () => view.unmount());
  });
});
