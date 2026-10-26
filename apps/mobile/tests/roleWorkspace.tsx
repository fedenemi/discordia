import { ToastProvider } from '../src/components/ui/ActionToast';
import { act, type ComponentProps } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, vi } from 'vitest';
import {
  clearActiveSession,
  setActiveSession,
  type RolesAdapter,
  type RoleMembersAdapter,
} from '@discordia/shared';
import {
  role,
  secondRole,
  serverId,
  session,
} from '../../../packages/shared/src/roles/testFixtures';
import { RolesPanel } from '../src/features/servers/RolesPanel';

vi.mock('react-native', async () => ({
  ...(await import('./nativePresentation')).nativePresentation,
}));
vi.mock('../src/core/mobileRolesAdapter', () => ({
  mobileRolesAdapter: {},
  mobileRoleMemberNamesReader: async () => new Map(),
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

export function roleService() {
  return {
    list: vi.fn<RolesAdapter['list']>().mockResolvedValue({
      roles: [role, { ...secondRole, name: 'Otro rol' }],
      nextCursor: null,
    }),
    create: vi.fn<RolesAdapter['create']>().mockResolvedValue(role),
    selectDefault: vi
      .fn<RolesAdapter['selectDefault']>()
      .mockResolvedValue({ ...role, isDefault: true }),
    delete: vi.fn<RolesAdapter['delete']>().mockResolvedValue(undefined),
    replacePermissions: vi
      .fn<RolesAdapter['replacePermissions']>()
      .mockImplementation(async (_server, id, input) => ({
        ...role,
        id,
        ...input,
        version: input.version + 1,
      })),
    listMembers: vi
      .fn<RoleMembersAdapter['listMembers']>()
      .mockResolvedValue({ members: [], nextCursor: null }),
  } satisfies RolesAdapter & RoleMembersAdapter;
}

export async function open(
  api = roleService(),
  props: Partial<ComponentProps<typeof RolesPanel>> = {},
) {
  const view = createRoot({ textComponentTypes: ['Text'] });
  roots.push(view);
  const render = async (next: Partial<ComponentProps<typeof RolesPanel>> = {}) =>
    act(async () => {
      view.render(
        <ToastProvider>
          <RolesPanel serverId={serverId} adapter={api} {...props} {...next} />
        </ToastProvider>,
      );
    });
  await render();
  return { api, view, root: view.container, render };
}

export function text(node: TestInstance): string {
  return node.children
    .map(child => (typeof child === 'string' ? child : text(child)))
    .join(' ');
}
export function controls(root: TestInstance, label: string | RegExp) {
  return root.queryAll(
    node =>
      node.type === 'Pressable' &&
      (typeof label === 'string'
        ? (node.props.accessibilityLabel ?? text(node)) === label
        : label.test(node.props.accessibilityLabel ?? text(node))),
  );
}
export function control(root: TestInstance, label: string | RegExp) {
  const result = controls(root, label)[0];
  if (!result) throw new Error(`Missing native action: ${label}`);
  return result;
}
export const disabled = (node: TestInstance) =>
  Boolean(node.props.disabled || node.props.accessibilityState?.disabled);
export async function click(root: TestInstance, label: string | RegExp) {
  await act(async () => {
    const node = control(root, label);
    if (!disabled(node)) node.props.onPress();
  });
}
export function input(root: TestInstance, label = 'Nombre del rol') {
  const node = root.queryAll(
    node => node.type === 'TextInput' && node.props.accessibilityLabel === label,
  )[0];
  if (!node) throw new Error(`Missing native input: ${label}`);
  return node;
}
export async function type(root: TestInstance, value: string, label = 'Nombre del rol') {
  await act(async () => input(root, label).props.onChangeText(value));
}
export async function expand(root: TestInstance, index = 0) {
  const node = root.queryAll(
    node =>
      node.type === 'Pressable' && node.props.accessibilityState?.expanded !== undefined,
  )[index];
  await act(async () => {
    if (!node.props.accessibilityState.expanded) node.props.onPress();
  });
  return node;
}
export async function createName(root: TestInstance, value: string) {
  if (
    !root.queryAll(
      node =>
        node.type === 'TextInput' && node.props.accessibilityLabel === 'Nombre del rol',
    ).length
  )
    await click(root, 'Crear rol');
  await type(root, value);
  await act(async () => input(root).props.onSubmitEditing());
}
