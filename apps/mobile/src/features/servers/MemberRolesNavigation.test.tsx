import { BackHandler } from 'react-native';
import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  type ServerDetail,
} from '@discordia/shared';
import {
  panelFixture,
  deferred,
  firstMember,
  roster,
  serverId,
  session,
  type PanelFixture,
} from '../../../../../scripts/memberRolesPanel.fixtures';
import { ServerDetails } from './ServerViews';
import { ServersScreen } from './ServersScreen';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const native = vi.hoisted(() => ({ open: vi.fn(), focus: vi.fn() }));
vi.mock('./ServerRail', () => ({ ServerRail: () => createElement('ServerRail') }));
vi.mock('./serverRail.styles', () => ({ styles: { workspace: {}, content: {} } }));
vi.mock('./useServerRail', () => ({ useServerRail: () => ({ expanded: false }) }));
vi.mock('../../core/mobileServersAdapter', () => ({
  mobileServersAdapter: {
    open: native.open,
    list: async () => ({ servers: [], nextCursor: null }),
  },
}));
vi.mock('../../core/mobileRolesAdapter', () => ({
  mobileRolesAdapter: { list: vi.fn(), create: vi.fn() },
  mobileRoleMemberNamesReader: vi.fn(),
}));
vi.mock('../../core/mobileGatewaySession', () => ({
  mobileGatewaySession: { refresh: vi.fn() },
}));
vi.mock('../../core/mobileChannelMessagesAdapter', () => ({
  mobileChannelMessagesAdapter: {},
}));
vi.mock('../../core/mobileUnreadAdapter', () => ({ mobileUnreadAdapter: undefined }));
vi.mock('../../core/mobileVoicePresenceAdapter', () => ({
  mobileVoicePresenceAdapter: undefined,
}));
vi.mock('../../core/config', () => ({
  loadMobileConfig: () => ({ apiBaseUrl: 'https://gateway.example.test' }),
}));
vi.mock('./InvitationsPanel', () => ({ InvitationsPanel: () => null }));
vi.mock('../voice/VoiceChannel', () => ({ VoiceChannel: () => null }));
vi.mock('expo-crypto', () => ({ randomUUID: vi.fn() }));
vi.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: vi.fn(),
  launchImageLibraryAsync: vi.fn(),
}));
vi.mock('expo-router', () => ({
  useFocusEffect: vi.fn(),
  useLocalSearchParams: () => ({ server: serverId }),
  router: { replace: vi.fn(), push: vi.fn() },
}));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaView: ({ children }: PropsWithChildren) =>
    createElement('SafeAreaView', {}, children),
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
    ActivityIndicator: host('ActivityIndicator'),
    FlatList: host('FlatList'),
    Image: host('Image'),
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    Modal: host('Modal'),
    Pressable: host('Pressable'),
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    Platform: { OS: 'android' },
    Keyboard: { addListener: vi.fn(() => ({ remove: vi.fn() })) },
    StyleSheet: { create: (styles: unknown) => styles },
    AccessibilityInfo: {
      setAccessibilityFocus: native.focus,
      announceForAccessibility: vi.fn(),
    },
    findNodeHandle: () => 184,
    BackHandler: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
  };
});
const detail: ServerDetail = {
  id: serverId,
  name: 'Test community',
  orderVersion: '1',
  canDeleteChannels: false,
  categories: [],
  channels: [],
};
const roots: Root[] = [];
function text(node: TestInstance): string {
  return node.children
    .map(child => (typeof child === 'string' ? child : text(child)))
    .join(' ');
}
function button(root: TestInstance, label: string) {
  const target = root
    .queryAll(node => node.type === 'Pressable')
    .find(node => node.props.accessibilityLabel === label || text(node) === label);
  if (!target) throw new Error(`Accessible button missing: ${label}`);
  return target;
}
async function press(root: TestInstance, label: string) {
  await act(async () => {
    const node = button(root, label);
    if (!node.props.disabled) node.props.onPress();
  });
}
async function show(fixture: PanelFixture, screen = false) {
  const view = createRoot({ textComponentTypes: ['Text'] });
  roots.push(view);
  const props = {
    rolesAdapter: fixture.rolesAdapter,
    memberRolesAdapter: fixture.adapter,
    profileNamesReader: fixture.profileNamesReader,
  };
  await act(async () =>
    view.render(
      screen ? (
        <ServersScreen
          {...props}
          user={{ displayName: 'Demo', email: 'demo@example.test' }}
          profile={vi.fn()}
        />
      ) : (
        <ServerDetails {...props} id={serverId} back={vi.fn()} openChannel={vi.fn()} />
      ),
    ),
  );
  await press(view.container, 'Administrar servidor');
  await press(view.container, 'Miembros');
  return view;
}
beforeEach(() => {
  setActiveSession(session);
  native.open.mockResolvedValue(detail);
  native.focus.mockClear();
});
afterEach(async () => {
  await act(async () => {
    roots.splice(0).forEach(view => view.unmount());
    clearActiveSession();
  });
});

describe('DIS-184 Android member-role navigation', () => {
  it('offers a separate action independent of channel hints and consumes the supplied boundaries', async () => {
    const fixture = panelFixture();
    const view = await show(fixture);
    expect(button(view.container, 'Roles y permisos')).toBeDefined();
    expect(button(view.container, 'Roles de miembros').props.accessibilityRole).toBe(
      'button',
    );
    expect(fixture.adapter.listMembers).not.toHaveBeenCalled();
    await press(view.container, 'Roles de miembros');
    expect(fixture.adapter.listMembers).toHaveBeenCalledExactlyOnceWith(
      serverId,
      null,
      expect.any(AbortSignal),
    );
    expect(fixture.profileNamesReader).toHaveBeenCalledExactlyOnceWith(
      roster.members.map(member => member.userId),
      expect.any(AbortSignal),
    );
  });

  it.each(['button', 'native back'] as const)(
    'closes by %s, returns accessibility focus and keeps server detail',
    async method => {
      const fixture = panelFixture();
      const view = await show(fixture);
      await press(view.container, 'Roles de miembros');
      if (method === 'button') await press(view.container, 'Cerrar roles de miembros');
      else {
        const modal = view.container.queryAll(node => node.type === 'Modal')[0];
        await act(async () => modal.props.onRequestClose());
      }
      expect(view.container.queryAll(node => node.type === 'Modal')).toHaveLength(0);
      expect(text(view.container)).toContain(detail.name);
      expect(native.focus).toHaveBeenCalledWith(184);
      expect(fixture.adapter.assignRole).not.toHaveBeenCalled();
    },
  );

  it('cancels name reads when leaving detail, ignores late names and reads fresh on reopen', async () => {
    const fixture = panelFixture();
    const old = deferred<ReadonlyMap<string, string>>();
    fixture.profileNamesReader.mockReturnValueOnce(old.promise);
    const view = await show(fixture);
    await press(view.container, 'Roles de miembros');
    await act(async () => view.unmount());
    roots.splice(roots.indexOf(view), 1);
    expect(fixture.profileNamesReader.mock.calls[0][1].aborted).toBe(true);
    const reopened = await show(fixture);
    await press(reopened.container, 'Roles de miembros');
    await act(async () => old.resolve(new Map([[firstMember.userId, 'Retired name']])));
    expect(text(reopened.container)).not.toContain('Retired name');
    expect(fixture.profileNamesReader).toHaveBeenCalledTimes(2);
  });

  it('forwards the supplied boundaries from ServersScreen to ServerDetails', async () => {
    const fixture = panelFixture();
    const view = await show(fixture, true);
    await press(view.container, 'Roles de miembros');
    expect(fixture.adapter.listMembers).toHaveBeenCalledTimes(1);
    expect(fixture.profileNamesReader).toHaveBeenCalledTimes(1);
  });
});

it('closes management on hardware Back before leaving the server', async () => {
  const fixture = panelFixture();
  const view = await show(fixture);
  const callback = vi.mocked(BackHandler.addEventListener).mock.calls.at(-1)?.[1];
  expect(callback).toBeDefined();
  await act(async () => {
    expect(callback?.({ type: 'hardwareBackPress', timeStamp: 0 })).toBe(true);
  });
  expect(
    button(view.container, 'Administrar servidor').props.accessibilityState.expanded,
  ).toBe(false);
  expect(fixture.adapter.listMembers).not.toHaveBeenCalled();
});

it('suspends management Back while the server rail covers it and restores the same section', async () => {
  const fixture = panelFixture();
  const view = await show(fixture);
  const listener = vi.mocked(BackHandler.addEventListener).mock.results.at(-1)?.value;
  const calls = vi.mocked(BackHandler.addEventListener).mock.calls.length;
  const renderCovered = (navigationExpanded: boolean) =>
    view.render(
      <ServerDetails
        id={serverId}
        back={vi.fn()}
        openChannel={vi.fn()}
        rolesAdapter={fixture.rolesAdapter}
        memberRolesAdapter={fixture.adapter}
        profileNamesReader={fixture.profileNamesReader}
        navigationExpanded={navigationExpanded}
      />,
    );
  await act(async () => renderCovered(true));
  expect(listener?.remove).toHaveBeenCalledOnce();
  expect(BackHandler.addEventListener).toHaveBeenCalledTimes(calls);
  expect(
    button(view.container, 'Administrar servidor').props.accessibilityState.expanded,
  ).toBe(true);
  await act(async () => renderCovered(false));
  expect(BackHandler.addEventListener).toHaveBeenCalledTimes(calls + 1);
  expect(button(view.container, 'Roles de miembros')).toBeDefined();
});
