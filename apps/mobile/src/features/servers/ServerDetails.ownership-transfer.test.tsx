import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  type ServerDetail,
} from '@discordia/shared';
import {
  firstRosterPage,
  ownerMembershipId,
  ownershipPanelFixture,
  pendingTransfer,
  serverId,
  targetMembershipId,
  targetSession,
} from '../../../../../scripts/ownershipTransferPanel.fixtures';
import { ServerDetails } from './ServerViews';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const native = vi.hoisted(() => ({ focus: vi.fn() }));
const servers = vi.hoisted(() => ({ open: vi.fn() }));
const roles = vi.hoisted(() => ({
  list: vi.fn(async () => ({ roles: [], nextCursor: null })),
  create: vi.fn(),
  selectDefault: vi.fn(),
  delete: vi.fn(),
  replacePermissions: vi.fn(),
  listMembers: vi.fn(),
  readMemberRoles: vi.fn(),
  assignRole: vi.fn(),
  removeRole: vi.fn(),
}));

vi.mock('../../core/mobileServersAdapter', () => ({ mobileServersAdapter: servers }));
vi.mock('../../core/mobileRolesAdapter', () => ({ mobileRolesAdapter: roles }));
vi.mock('./RolesPanel', () => ({ RolesPanel: () => null }));
vi.mock('./MemberRolesPanel', () => ({ MemberRolesPanel: () => null }));
vi.mock('./ModerationPanel', () => ({ ModerationPanel: () => null }));
vi.mock('./InvitationsPanel', () => ({ InvitationsPanel: () => null }));
vi.mock('../voice/VoiceChannel', () => ({ VoiceChannel: () => null }));
vi.mock('expo-router', () => ({ useFocusEffect: vi.fn() }));
vi.mock('expo-crypto', () => ({ randomUUID: vi.fn() }));
vi.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: vi.fn(),
  launchImageLibraryAsync: vi.fn(),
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
    ActivityIndicator: host('ActivityIndicator'),
    FlatList: host('FlatList'),
    Image: host('Image'),
    Keyboard: { addListener: vi.fn(() => ({ remove: vi.fn() })) },
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    Modal: host('Modal'),
    Platform: { OS: 'android' },
    Pressable: host('Pressable'),
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    StyleSheet: { create: (styles: unknown) => styles },
    AccessibilityInfo: {
      announceForAccessibility: vi.fn(),
      setAccessibilityFocus: native.focus,
    },
    findNodeHandle: () => 211,
    BackHandler: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
  };
});

const detail = (ownerMembership: string): ServerDetail => ({
  id: serverId,
  name: 'Ownership community',
  ownerMembershipId: ownerMembership,
  orderVersion: '1',
  categories: [],
  channels: [],
});

function text(node: TestInstance): string {
  return node.children
    .map(child => (typeof child === 'string' ? child : text(child)))
    .join(' ');
}

function button(root: TestInstance, label: string) {
  const found = root
    .queryAll(node => node.type === 'Pressable')
    .find(
      node =>
        node.props.accessibilityRole === 'button' &&
        (node.props.accessibilityLabel === label || text(node).trim() === label),
    );
  if (!found) throw new Error(`Button not found: ${label}`);
  return found;
}

async function press(root: TestInstance, label: string) {
  await act(async () => button(root, label).props.onPress());
}

let view: Root;
beforeEach(() => {
  native.focus.mockReset();
  setActiveSession(targetSession);
});
afterEach(async () => {
  await act(async () => view?.unmount());
  clearActiveSession();
  vi.clearAllMocks();
});

describe('Android ownership transfer server detail', () => {
  it('accepts from the native panel, refreshes owner, and returns accessibility focus', async () => {
    const panel = ownershipPanelFixture();
    vi.mocked(panel.adapter.pending).mockResolvedValue(pendingTransfer);
    vi.mocked(panel.membersAdapter.listMembers).mockResolvedValue({
      ...firstRosterPage,
      nextCursor: null,
    });
    servers.open
      .mockResolvedValueOnce(detail(ownerMembershipId))
      .mockResolvedValue(detail(targetMembershipId));
    view = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => {
      view.render(
        <ServerDetails
          id={serverId}
          back={vi.fn()}
          openChannel={vi.fn()}
          memberRolesAdapter={panel.membersAdapter}
          profileNamesReader={panel.profileNamesReader}
          ownershipTransfersAdapter={panel.adapter}
        />,
      );
    });
    await press(view.container, 'Administrar servidor');
    await press(view.container, 'Transferir propiedad');
    expect(text(view.container)).toContain(ownerMembershipId);
    await press(view.container, 'Aceptar transferencia');
    await press(view.container, 'Confirmar aceptación');
    expect(servers.open).toHaveBeenCalledTimes(2);
    expect(text(view.container)).toContain(targetMembershipId);
    await press(view.container, 'Cerrar transferencia');
    expect(native.focus).toHaveBeenCalledWith(211);
  });

  it('keeps the transfer entry usable with large text and native Back', async () => {
    const panel = ownershipPanelFixture();
    servers.open.mockResolvedValue(detail(ownerMembershipId));
    view = createRoot({ textComponentTypes: ['Text'] });
    await act(async () => {
      view.render(
        <ServerDetails
          id={serverId}
          back={vi.fn()}
          openChannel={vi.fn()}
          memberRolesAdapter={panel.membersAdapter}
          profileNamesReader={panel.profileNamesReader}
          ownershipTransfersAdapter={panel.adapter}
        />,
      );
    });
    await press(view.container, 'Administrar servidor');
    await press(view.container, 'Transferir propiedad');
    const modal = view.container.queryAll(node => node.type === 'Modal')[0];
    await act(async () => modal.props.onRequestClose());
    expect(native.focus).toHaveBeenCalledWith(211);
  });
});
