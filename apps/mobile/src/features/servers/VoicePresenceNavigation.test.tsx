import { act, createElement, useEffect, type PropsWithChildren } from 'react';
import { createRoot, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setAuthenticatedUser,
  type VoicePresenceWatch,
  type RolesAdapter,
} from '@discordia/shared';
import { ServerDetails } from './ServerViews';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const lifecycle = vi.hoisted(() => ({
  change: undefined as undefined | ((state: string) => void),
}));
const servers = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('../../core/mobileServersAdapter', () => ({ mobileServersAdapter: servers }));
const rolesAdapter = vi.hoisted(() => ({
  list: vi.fn<RolesAdapter['list']>(),
  create: vi.fn<RolesAdapter['create']>(),
  selectDefault: vi.fn<RolesAdapter['selectDefault']>(),
  replacePermissions: vi.fn<RolesAdapter['replacePermissions']>(),
  listMembers: vi.fn(),
}));
const roleMemberNamesReader = vi.hoisted(() => vi.fn(async () => new Map()));
vi.mock('../../core/mobileRolesAdapter', () => ({
  mobileRolesAdapter: rolesAdapter,
  mobileRoleMemberNamesReader: roleMemberNamesReader,
}));
vi.mock('./InvitationsPanel', () => ({ InvitationsPanel: () => null }));
vi.mock('../voice/VoiceChannel', () => ({ VoiceChannel: () => null }));
vi.mock('expo-crypto', () => ({ randomUUID: vi.fn() }));
vi.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: vi.fn(),
  launchImageLibraryAsync: vi.fn(),
}));
vi.mock('expo-router', () => ({
  useFocusEffect: (effect: () => void | (() => void)) => useEffect(effect, [effect]),
}));
vi.mock('react-native', async () => {
  const { nativePresentation } = await import('../../../tests/nativePresentation');
  const host = (name: string) => {
    function NativeHost({
      children,
      ...props
    }: PropsWithChildren<Record<string, unknown>>) {
      return createElement(name, props, children);
    }
    NativeHost.displayName = name;
    return NativeHost;
  };
  return {
    ...nativePresentation,
    BackHandler: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
    ActivityIndicator: host('ActivityIndicator'),
    Image: host('Image'),
    FlatList: host('FlatList'),
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    Modal: host('Modal'),
    Pressable: host('Pressable'),
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    Platform: { OS: 'android' },
    StyleSheet: { create: (styles: unknown) => styles },
    AppState: {
      currentState: 'active',
      addEventListener: (_event: string, callback: (state: string) => void) => {
        lifecycle.change = callback;
        return { remove: vi.fn() };
      },
    },
  };
});
const text = (root: TestInstance, value: string) =>
  root.queryAll(node => node.type === 'Text' && node.children.join('') === value);
beforeEach(() => {
  setAuthenticatedUser({ email: 'ana@example.test', displayName: 'Ana' });
  servers.open.mockResolvedValue({
    id: 'server',
    name: 'Comunidad',
    ownerMembershipId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    categories: [],
    orderVersion: '1',
    channels: [{ id: 'voice', name: 'Sala', kind: 'voice' }],
  });
});
afterEach(() => {
  clearActiveSession();
  vi.clearAllMocks();
});

describe('voice presence in Android navigation', () => {
  it('updates names without joining and discards presence on background, access loss, and exit', async () => {
    const calls: VoicePresenceWatch[] = [];
    const presence = {
      watch: vi.fn((input: VoicePresenceWatch) => {
        calls.push(input);
      }),
    };
    const view = createRoot({ textComponentTypes: ['Text'] });
    await act(async () =>
      view.render(
        <ServerDetails
          id="server"
          back={vi.fn()}
          openChannel={vi.fn()}
          voicePresenceAdapter={presence}
        />,
      ),
    );
    expect(calls).toHaveLength(1);
    expect(text(view.container, 'Consultando participantes…')).toHaveLength(1);
    const participant = {
      participant_id: 'temporary',
      user_id: 'user',
      displayName: 'Bruno',
      muted: true,
    };
    await act(async () =>
      calls[0].onChannel('voice', { status: 'ready', participants: [participant] }),
    );
    expect(text(view.container, 'Bruno')).toHaveLength(1);
    await act(async () =>
      calls[0].onChannel('voice', { status: 'ready', participants: [] }),
    );
    expect(text(view.container, 'Sin participantes por ahora.')).toHaveLength(1);
    await act(async () => lifecycle.change?.('background'));
    expect(calls[0].signal.aborted).toBe(true);
    await act(async () =>
      calls[0].onChannel('voice', { status: 'ready', participants: [participant] }),
    );
    expect(text(view.container, 'Bruno')).toHaveLength(0);
    await act(async () => lifecycle.change?.('active'));
    expect(calls).toHaveLength(2);
    await act(async () =>
      calls[1].onChannel('voice', { status: 'ready', participants: [participant] }),
    );
    await act(async () =>
      calls[1].onChannel('voice', { status: 'unavailable', participants: [] }),
    );
    expect(text(view.container, 'Bruno')).toHaveLength(0);
    const button = view.container.queryAll(
      node =>
        node.type === 'Pressable' && text(node, 'Reintentar participantes').length > 0,
    )[0];
    await act(async () => button.props.onPress());
    expect(calls[1].signal.aborted).toBe(true);
    expect(calls).toHaveLength(3);
    await act(async () => view.unmount());
    expect(calls[2].signal.aborted).toBe(true);
  });
});
