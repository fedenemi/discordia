import { act, type ComponentProps } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  type ServerDetail,
} from '@discordia/shared';
import {
  role,
  secondRole,
  serverId,
  session,
} from '../../../packages/shared/src/roles/testFixtures';
import {
  channelId,
  otherChannelId,
  overrideAdapter,
} from '../../../packages/shared/src/roles/channelRoleOverrides.testFixtures';
import { ToastProvider } from '../src/components/ui/ActionToast';
import { ChannelPermissionsPanel } from '../src/features/servers/ChannelPermissionsPanel';

vi.mock('../src/core/mobileRolesAdapter', () => ({
  mobileRolesAdapter: {},
  mobileChannelRoleOverridesAdapter: {},
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const roots: Root[] = [];
beforeEach(() => setActiveSession(session));
afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount();
  });
  clearActiveSession();
  vi.clearAllMocks();
});
export const server: ServerDetail = {
  id: serverId,
  name: 'Learning',
  ownerMembershipId: '00000000-0000-4000-8000-000000001175',
  orderVersion: '1',
  categories: [],
  canDeleteChannels: false,
  canManageChannelPermissions: true,
  channels: [
    {
      id: channelId,
      name: 'General',
      kind: 'text',
      position: 0,
      version: 1,
    },
    {
      id: otherChannelId,
      name: 'Voice',
      kind: 'voice',
      position: 1,
      version: 1,
    },
  ],
};
export function services() {
  return {
    adapter: overrideAdapter(),
    rolesAdapter: {
      list: vi.fn(async () => ({
        roles: [role, { ...secondRole, name: 'Other' }],
        nextCursor: null as string | null,
      })),
      create: vi.fn(),
      selectDefault: vi.fn(),
      delete: vi.fn(),
      replacePermissions: vi.fn(),
    },
    refresh: vi.fn(),
  };
}
export async function open(
  api = services(),
  props: Partial<ComponentProps<typeof ChannelPermissionsPanel>> = {},
) {
  const view = createRoot({ textComponentTypes: ['Text'] });
  roots.push(view);
  const render = async (
    next: Partial<ComponentProps<typeof ChannelPermissionsPanel>> = {},
  ) =>
    act(async () => {
      view.render(
        <ToastProvider>
          <ChannelPermissionsPanel
            server={server}
            stale={false}
            {...api}
            {...props}
            {...next}
          />
        </ToastProvider>,
      );
    });
  await render();
  return { ...api, view, root: view.container, render };
}
export function text(node: TestInstance): string {
  return node.children
    .map(child => (typeof child === 'string' ? child : text(child)))
    .join(' ');
}
export function controls(root: TestInstance, label: string) {
  return root.queryAll(
    node =>
      node.type === 'Pressable' &&
      (node.props.accessibilityLabel ?? text(node)) === label,
  );
}
export function control(root: TestInstance, label: string) {
  const result = controls(root, label)[0];
  if (!result) throw new Error(`Missing native action: ${label}`);
  return result;
}
export const disabled = (node: TestInstance) =>
  Boolean(node.props.disabled || node.props.accessibilityState?.disabled);
export async function click(root: TestInstance, label: string) {
  await act(async () => {
    const node = control(root, label);
    if (!disabled(node)) node.props.onPress();
  });
}
export async function select(root: TestInstance, label: string, option: string) {
  const input = root.queryAll(
    node => node.type === 'TextInput' && node.props.accessibilityLabel === label,
  )[0];
  await act(async () => {
    if (input.props.editable !== false) input.props.onFocus();
  });
  await click(root, option);
}
export async function edit(root: TestInstance, channel = 'General', selectedRole = role) {
  await click(root, 'Permisos por canal');
  await select(root, 'Buscar canal', channel);
  await select(
    root,
    'Buscar rol en la lista cargada',
    `${selectedRole.name} · ${selectedRole.id}`,
  );
}
export async function reviewAndSave(root: TestInstance) {
  await click(root, 'Revisar cambios');
  await click(root, 'Confirmar permisos');
}
export async function back(root: TestInstance) {
  await act(async () =>
    root.queryAll(node => node.type === 'Modal')[0].props.onRequestClose(),
  );
}
