import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  RoleError,
  setActiveSession,
  type RolePermission,
} from '@discordia/shared';
import {
  deferred,
  serverId,
  session,
} from '../../../../../packages/shared/src/roles/testFixtures';
import {
  permissionLabels,
  permissionService,
  savedRole,
  rolePermissionEditorContract,
  type OpenPermissionEditor,
} from '../../../../../scripts/rolePermissionEditor.contract';
import { RolesPanel } from './RolesPanel';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('../../core/mobileRolesAdapter', () => ({
  mobileRolesAdapter: {},
  mobileRoleMemberNamesReader: vi.fn(async () => new Map()),
}));
vi.mock('react-native', () => {
  function host(type: string) {
    return function Host({
      children,
      ...props
    }: PropsWithChildren<Record<string, unknown>>) {
      return createElement(type, props, children);
    };
  }
  return {
    ActivityIndicator: host('ActivityIndicator'),
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    // Android removes this subtree when hidden; editor ownership must outlive it.
    Modal: ({
      visible,
      children,
      ...props
    }: PropsWithChildren<Record<string, unknown>>) =>
      visible ? createElement('Modal', { visible, ...props }, children) : null,
    Pressable: host('Pressable'),
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    Platform: { OS: 'android' },
    StyleSheet: {
      create: (styles: unknown) => styles,
      flatten: (styles: unknown) => styles,
    },
    AccessibilityInfo: { announceForAccessibility: vi.fn() },
  };
});

async function settle(action: () => void) {
  await act(async () => {
    action();
    await Promise.resolve();
    await Promise.resolve();
  });
}
const views: Root[] = [];
beforeEach(() => setActiveSession(session));
afterEach(async () => {
  for (const view of views.splice(0)) await settle(() => view.unmount());
  clearActiveSession();
  vi.clearAllMocks();
});

function text(node: TestInstance): string {
  return node.children
    .map(child => (typeof child === 'string' ? child : text(child)))
    .join('');
}
function matches(value: string, label: string | RegExp) {
  return typeof label === 'string' ? value === label : label.test(value);
}
function controls(root: TestInstance, label: string | RegExp) {
  return root.queryAll(
    node =>
      node.type === 'Pressable' &&
      matches(node.props.accessibilityLabel ?? text(node), label),
  );
}
function control(root: TestInstance, label: string | RegExp) {
  const found = controls(root, label)[0];
  if (!found) throw new Error(`Native control not found: ${label}`);
  return found;
}
function checkbox(root: TestInstance, permission: RolePermission) {
  const found = root.queryAll(
    node =>
      node.type === 'Pressable' &&
      node.props.accessibilityRole === 'checkbox' &&
      permissionLabels[permission].test(node.props.accessibilityLabel ?? ''),
  )[0];
  if (!found) throw new Error(`Native permission checkbox not found: ${permission}`);
  return found;
}
function editButtons(root: TestInstance) {
  const catalog = root.queryAll(
    node => node.type === 'View' && node.props.accessibilityLabel === 'Catálogo de roles',
  )[0];
  if (!catalog) throw new Error('Native role catalog not found');
  const buttons = controls(catalog, /^Editar permisos/);
  if (!buttons.length) throw new Error('Native control not found: Editar permisos');
  return buttons;
}

const open: OpenPermissionEditor = async api => {
  const view = createRoot({ textComponentTypes: ['Text'] });
  views.push(view);
  await settle(() => view.render(<RolesPanel serverId={serverId} adapter={api} />));
  await settle(() => control(view.container, 'Roles').props.onPress());
  expect(api.list).toHaveBeenCalledTimes(1);
  return {
    click: label =>
      settle(() => {
        const target = control(view.container, label);
        if (!target.props.disabled && !target.props.accessibilityState?.disabled)
          target.props.onPress();
      }),
    select: (index = 0) =>
      settle(() => {
        const target = editButtons(view.container)[index];
        if (!target.props.disabled && !target.props.accessibilityState?.disabled)
          target.props.onPress();
      }),
    toggle: permission =>
      settle(() => {
        const target = checkbox(view.container, permission);
        if (!target.props.disabled && !target.props.accessibilityState?.disabled)
          target.props.onPress();
      }),
    checked: permission =>
      checkbox(view.container, permission).props.accessibilityState?.checked === true,
    disabled: label => {
      const targets = controls(view.container, label);
      if (!targets.length) throw new Error(`Native control not found: ${label}`);
      return targets.every(target =>
        target.props.accessibilityRole === 'checkbox'
          ? target.props.accessibilityState?.disabled === true
          : target.props.disabled === true ||
            target.props.accessibilityState?.disabled === true,
      );
    },
    checkboxCount: () =>
      view.container.queryAll(
        node => node.type === 'Pressable' && node.props.accessibilityRole === 'checkbox',
      ).length,
    has: label =>
      view.container.queryAll(node => node.type === 'Text' && matches(text(node), label))
        .length > 0,
    editorVisible: () =>
      controls(view.container, /^(?:Guardar|Guardando) permisos/).length > 0,
    savedVisible: () =>
      view.container.queryAll(
        node =>
          node.type === 'View' &&
          /permisos guardados/i.test(node.props.accessibilityLabel ?? ''),
      ).length > 0,
    savedText: () => {
      const saved = view.container.queryAll(
        node =>
          node.type === 'View' &&
          /permisos guardados/i.test(node.props.accessibilityLabel ?? ''),
      )[0];
      if (!saved) throw new Error('Native saved permissions region not found');
      return text(saved);
    },
    editLabels: () =>
      editButtons(view.container).map(
        target => target.props.accessibilityLabel ?? text(target),
      ),
    setName: value =>
      settle(() =>
        view.container
          .queryAll(
            node =>
              node.type === 'TextInput' &&
              node.props.accessibilityLabel === 'Nombre del rol',
          )[0]
          .props.onChangeText(value),
      ),
    dismiss: () =>
      settle(() =>
        view.container.queryAll(node => node.type === 'Modal')[0].props.onRequestClose(),
      ),
    submitTwice: () => {
      const handler = control(view.container, 'Guardar permisos').props.onPress;
      return settle(() => {
        handler();
        handler();
      });
    },
    replace: (id, adapter) =>
      settle(() => view.render(<RolesPanel serverId={id} adapter={adapter} />)),
    settle,
  };
};

rolePermissionEditorContract('Android', open);

describe('Android permission editor accessibility (DIS-180)', () => {
  it.each(['success', 'failure'] as const)(
    'announces an acknowledged save politely before a refresh %s settles',
    async outcome => {
      const api = permissionService();
      const acknowledgement = deferred<typeof savedRole>();
      const refresh = deferred<{
        roles: readonly (typeof savedRole)[];
        nextCursor: null;
      }>();
      api.replacePermissions.mockReturnValueOnce(acknowledgement.promise);
      api.list
        .mockResolvedValueOnce({ roles: [savedRole], nextCursor: null })
        .mockReturnValueOnce(refresh.promise);
      const ui = await open(api);
      await ui.select();
      await ui.click('Guardar permisos');
      expect(ui.savedVisible()).toBe(false);
      await ui.settle(() => acknowledgement.resolve({ ...savedRole, version: 9 }));
      expect(api.list).toHaveBeenCalledTimes(2);
      const announcement = () =>
        views
          .at(-1)!
          .container.queryAll(
            node =>
              (node.type === 'Text' || node.type === 'View') &&
              node.props.accessibilityLiveRegion === 'polite' &&
              /permisos.*guardad|guardad.*permisos/i.test(text(node)),
          );
      expect(announcement().length).toBeGreaterThan(0);
      expect(ui.savedText()).toMatch(/versión\s*:?\s*9/i);
      await ui.settle(() => {
        if (outcome === 'failure') refresh.reject(new RoleError('network_error'));
        else refresh.resolve({ roles: [{ ...savedRole, version: 9 }], nextCursor: null });
      });
      expect(announcement().length).toBeGreaterThan(0);
      expect(ui.savedText()).toMatch(/versión\s*:?\s*9/i);
      expect(ui.has(new RoleError('network_error').message)).toBe(outcome === 'failure');
      expect(api.replacePermissions).toHaveBeenCalledTimes(1);
    },
  );

  it('uses named native checkboxes, supports large text and keeps controls in scrollable content', async () => {
    const ui = await open(permissionService());
    await ui.select();
    const root = views.at(-1)!.container;
    const scroll = root.queryAll(node => node.type === 'ScrollView')[0];
    expect(scroll).toBeDefined();
    for (const permission of Object.keys(permissionLabels) as RolePermission[]) {
      const target = checkbox(scroll, permission);
      expect(target.props.accessibilityLabel).toMatch(permissionLabels[permission]);
      expect(target.props.accessibilityState).toMatchObject({
        checked: expect.any(Boolean),
        disabled: false,
      });
      for (const label of target.queryAll(node => node.type === 'Text')) {
        expect(label.props.allowFontScaling).not.toBe(false);
      }
    }
    await ui.toggle('manage_messages');
    expect(checkbox(root, 'manage_messages').props.accessibilityState.checked).toBe(true);
    await ui.dismiss();
    expect(ui.editorVisible()).toBe(false);
    await ui.click('Roles');
    expect(ui.checked('manage_messages')).toBe(true);
  });

  it('exposes safe mutation feedback through native live regions', async () => {
    const api = permissionService();
    api.replacePermissions.mockRejectedValueOnce(
      new RoleError('own_administrator_removal'),
    );
    const ui = await open(api);
    await ui.select();
    await ui.click('Guardar permisos');
    const feedback = views
      .at(-1)!
      .container.queryAll(
        node =>
          node.type === 'Text' &&
          text(node) === new RoleError('own_administrator_removal').message,
      );
    expect(feedback.length).toBeGreaterThan(0);
    expect(
      feedback.some(
        node =>
          node.props.accessibilityLiveRegion === 'assertive' ||
          node.props.accessibilityLiveRegion === 'polite',
      ),
    ).toBe(true);
  });
});
