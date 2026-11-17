import { fakeLiveGateway } from '../../../../../packages/shared/src/live/liveGateway.test-support';
import { ToastProvider } from '../../components/ui/ActionToast';
import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LiveGatewayProvider,
  clearActiveSession,
  setActiveSession,
  RoleError,
  type RolesAdapter,
  type RolePage,
  type ServerRole,
} from '@discordia/shared';
import {
  deferred,
  defaultRole,
  secondRole,
  selectedDefault,
  role,
  serverId,
  otherServerId,
  session,
} from '../../../../../packages/shared/src/roles/testFixtures';
import { DefaultRolePanel } from './DefaultRolePanel';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('../../core/config', () => ({
  loadMobileConfig: () => ({ apiBaseUrl: 'https://gateway.example.test' }),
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
    Pressable: host('Pressable'),
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    View: host('View'),
    StyleSheet: { create: (styles: unknown) => styles },
  };
});

const roots: Root[] = [];
const saveName = 'Guardar rol predeterminado';
const refreshName = 'Reintentar roles';
function adapter(): RolesAdapter {
  return {
    list: vi
      .fn()
      .mockResolvedValue({ roles: [defaultRole, secondRole], nextCursor: null }),
    create: vi.fn(),
    replacePermissions: vi.fn<RolesAdapter['replacePermissions']>(),
    selectDefault: vi.fn().mockResolvedValue(selectedDefault),
    delete: vi.fn<RolesAdapter['delete']>().mockResolvedValue(undefined),
  };
}
function texts(root: TestInstance) {
  return root.queryAll(node => node.type === 'Text');
}
function text(root: TestInstance, pattern: RegExp) {
  const found = texts(root).find(node => pattern.test(node.children.join('')));
  if (!found) throw new Error(`Text not found: ${pattern}`);
  return found;
}
function button(root: TestInstance, name: string) {
  const found = root
    .queryAll(node => node.type === 'Pressable')
    .find(
      node =>
        node.props.accessibilityRole === 'button' &&
        (node.props.accessibilityLabel === name ||
          texts(node).some(child => child.children.join('') === name)),
    );
  if (!found) throw new Error(`Accessible button not found: ${name}`);
  return found;
}
function radio(root: TestInstance, position: number) {
  const found = root
    .queryAll(node => node.type === 'Pressable')
    .find(
      node =>
        node.props.accessibilityRole === 'radio' &&
        new RegExp(`posición ${position}`).test(String(node.props.accessibilityLabel)),
    );
  if (!found) throw new Error(`Accessible role choice not found: position ${position}`);
  return found;
}
async function press(root: TestInstance, name: string) {
  await act(async () => {
    const target = button(root, name);
    if (!target.props.disabled) target.props.onPress();
  });
}
async function choose(root: TestInstance, position = 2) {
  await act(async () => {
    const target = radio(root, position);
    if (!target.props.disabled) target.props.onPress();
  });
}
/** A session socket the test can use to ask the panel for a re-read. */
let live = fakeLiveGateway();
async function show(api = adapter()) {
  const view = createRoot({ textComponentTypes: ['Text'] });
  roots.push(view);
  await act(async () =>
    view.render(
      <LiveGatewayProvider gateway={live.gateway}>
        <ToastProvider>
          <DefaultRolePanel serverId={serverId} adapter={api} />
        </ToastProvider>
      </LiveGatewayProvider>,
    ),
  );
  return { api, view, root: view.container };
}
function hasText(root: TestInstance, pattern: RegExp) {
  return texts(root).some(node => pattern.test(node.children.join('')));
}
beforeEach(() => {
  live = fakeLiveGateway();
  setActiveSession(session);
});
afterEach(async () => {
  await act(async () => {
    roots.splice(0).forEach(view => view.unmount());
    clearActiveSession();
  });
  vi.unstubAllGlobals();
});

describe('Android default-role presentation with the real shared hook (DIS-188)', () => {
  it('identifies the observed default, explains future joins/latest reads, and exposes no deletion', async () => {
    const { root, api } = await show();
    expect(text(root, /Rol predeterminado actual:/).children.join('')).toContain(
      defaultRole.name,
    );
    expect(text(root, /Rol predeterminado actual:/).children.join('')).toMatch(
      /posición 1/,
    );
    text(root, /aplica.*futuros ingresos/i);
    text(root, /no.*(reasigna|cambia).*miembros existentes/i);
    text(root, /últimas lecturas/i);
    expect(
      root
        .queryAll(node => node.type === 'Pressable')
        .some(node =>
          /eliminar|borrar/i.test(
            String(node.props.accessibilityLabel) +
              texts(node)
                .map(child => child.children.join(''))
                .join(' '),
          ),
        ),
    ).toBe(false);
    expect(button(root, saveName).props.accessibilityState).toMatchObject({
      disabled: true,
    });
    expect(api.create).not.toHaveBeenCalled();
  });

  it('offers radio choices with distinct labels for equal names and mutates only on explicit Save', async () => {
    const { root, api } = await show();
    expect(radio(root, 1).props.accessibilityLabel).toContain(defaultRole.name);
    expect(radio(root, 2).props.accessibilityLabel).toContain(secondRole.name);
    expect(radio(root, 1).props.accessibilityState).toMatchObject({ checked: false });
    expect(radio(root, 2).props.accessibilityState).toMatchObject({ checked: false });
    await choose(root);
    expect(radio(root, 2).props.accessibilityState).toMatchObject({ checked: true });
    expect(radio(root, 1).props.accessibilityState).toMatchObject({ checked: false });
    expect(api.selectDefault).not.toHaveBeenCalled();
    await press(root, saveName);
    expect(api.selectDefault).toHaveBeenCalledExactlyOnceWith(
      serverId,
      { roleId: secondRole.id },
      expect.any(AbortSignal),
    );
    expect(api.create).not.toHaveBeenCalled();
  });

  it('allows native text scaling and gives role/save/recovery controls 48-point minimum touch targets', async () => {
    const { root } = await show();
    expect(texts(root).every(node => node.props.allowFontScaling !== false)).toBe(true);
    for (const target of [radio(root, 1), radio(root, 2), button(root, saveName)]) {
      const style =
        typeof target.props.style === 'function'
          ? target.props.style({ pressed: false })
          : target.props.style;
      const flattened = Object.assign({}, ...[style].flat(Infinity).filter(Boolean));
      expect(flattened.minHeight).toBeGreaterThanOrEqual(48);
    }
  });
  it('shows accessible loading, then an empty unresolved catalog without claiming no default exists', async () => {
    const api = adapter();
    const read = deferred<RolePage>();
    vi.mocked(api.list).mockReturnValueOnce(read.promise);
    const { root } = await show(api);
    text(root, /Cargando roles/i);
    expect(
      root.queryAll(node => node.props.accessibilityLiveRegion === 'polite').length,
    ).toBeGreaterThan(0);
    expect(hasText(root, /Rol predeterminado actual:/)).toBe(false);
    expect(button(root, saveName).props.disabled).toBe(true);
    await act(async () => read.resolve({ roles: [], nextCursor: null }));
    text(root, /No hay roles en las páginas cargadas/i);
    text(root, /No se pudo establecer el rol predeterminado actual/i);
    expect(hasText(root, /no existe.*predeterminado/i)).toBe(false);
    expect(root.queryAll(node => node.props.accessibilityRole === 'radio')).toHaveLength(
      0,
    );
    // Nothing failed, so no retry is offered; the list follows role events.
    expect(hasText(root, new RegExp(`^${refreshName}$`))).toBe(false);
    await act(async () => live.resync());
    expect(api.list).toHaveBeenCalledTimes(2);
  });

  it('performs bounded explicit paging and disables repeated continuation while loading', async () => {
    const api = adapter();
    const next = deferred<RolePage>();
    vi.mocked(api.list)
      .mockResolvedValueOnce({ roles: [secondRole], nextCursor: secondRole.id })
      .mockReturnValueOnce(next.promise);
    const { root } = await show(api);
    text(root, /No se pudo establecer el rol predeterminado actual/i);
    expect(api.list).toHaveBeenCalledTimes(1);
    await press(root, 'Cargar más roles');
    expect(button(root, 'Cargar más roles').props.accessibilityState).toMatchObject({
      disabled: true,
    });
    await press(root, 'Cargar más roles');
    expect(api.list).toHaveBeenNthCalledWith(
      2,
      serverId,
      secondRole.id,
      expect.any(AbortSignal),
    );
    expect(api.list).toHaveBeenCalledTimes(2);
    await act(async () => next.resolve({ roles: [defaultRole], nextCursor: null }));
    text(root, /Rol predeterminado actual:.*posición 1/);
    expect(hasText(root, /^Cargar más roles$/)).toBe(false);
    await act(async () => live.resync());
    expect(api.list).toHaveBeenNthCalledWith(3, serverId, null, expect.any(AbortSignal));
  });

  it('locks repeated presses and choices until a pending save settles, then displays the refreshed authority', async () => {
    const api = adapter();
    const command = deferred<ServerRole>();
    const read = deferred<RolePage>();
    vi.mocked(api.selectDefault).mockReturnValueOnce(command.promise);
    vi.mocked(api.list)
      .mockResolvedValueOnce({ roles: [defaultRole, secondRole], nextCursor: null })
      .mockReturnValueOnce(read.promise);
    const { root } = await show(api);
    await choose(root);
    await press(root, saveName);
    expect(button(root, saveName).props.disabled).toBe(true);
    expect(button(root, saveName).props.accessibilityState).toMatchObject({
      disabled: true,
    });
    expect(radio(root, 1).props.accessibilityState).toMatchObject({ disabled: true });
    await press(root, saveName);
    await choose(root, 1);
    expect(api.selectDefault).toHaveBeenCalledTimes(1);
    await act(async () => command.resolve(selectedDefault));
    text(root, /Cambio confirmado:.*posición 2/);
    expect(hasText(root, /Rol predeterminado actual:/)).toBe(false);
    await act(async () =>
      read.resolve({ roles: [role, selectedDefault], nextCursor: null }),
    );
    text(root, /Rol predeterminado actual:.*posición 2/);
    expect(api.selectDefault).toHaveBeenCalledTimes(1);
  });

  it('retains acknowledgement after a refresh failure and recovers with a read without another mutation', async () => {
    const api = adapter();
    const failure = new RoleError('network_error');
    vi.mocked(api.list)
      .mockResolvedValueOnce({ roles: [defaultRole, secondRole], nextCursor: null })
      .mockRejectedValueOnce(failure)
      .mockResolvedValue({ roles: [role, selectedDefault], nextCursor: null });
    const { root } = await show(api);
    await choose(root);
    await press(root, saveName);
    text(root, /Cambio confirmado:.*posición 2/);
    const error = texts(root).find(node => node.children.join('') === failure.message);
    expect(error?.props.accessibilityRole).toBe('alert');
    expect(hasText(root, /Rol predeterminado actual:/)).toBe(false);
    await press(root, refreshName);
    text(root, /Rol predeterminado actual:.*posición 2/);
    expect(texts(root).some(node => node.children.join('') === failure.message)).toBe(
      false,
    );
    expect(api.selectDefault).toHaveBeenCalledTimes(1);
  });

  it('explains uncertainty, blocks another save and clears it only after an explicit read sees the marker', async () => {
    const api = adapter();
    vi.mocked(api.selectDefault).mockRejectedValueOnce(
      new RoleError('default_selection_uncertain'),
    );
    const { root } = await show(api);
    await choose(root);
    await press(root, saveName);
    text(root, /puede haberse aplicado/i);
    expect(
      texts(root).some(
        node =>
          node.children.join('') === new RoleError('default_selection_uncertain').message,
      ),
    ).toBe(true);
    expect(hasText(root, /Cambio confirmado:/)).toBe(false);
    expect(button(root, saveName).props.disabled).toBe(true);
    await press(root, saveName);
    expect(api.selectDefault).toHaveBeenCalledTimes(1);
    expect(api.list).toHaveBeenCalledTimes(1);
    vi.mocked(api.list)
      .mockResolvedValueOnce({ roles: [secondRole], nextCursor: secondRole.id })
      .mockResolvedValueOnce({ roles: [selectedDefault], nextCursor: null });
    await press(root, refreshName);
    expect(button(root, saveName).props.disabled).toBe(true);
    await press(root, 'Cargar más roles');
    text(root, /Rol predeterminado actual:.*posición 2/);
    await choose(root);
    expect(button(root, saveName).props.disabled).toBe(false);
    expect(api.selectDefault).toHaveBeenCalledTimes(1);
  });

  it.each(['forbidden', 'network_error', 'service_unavailable'] as const)(
    'shows safe %s catalog feedback with explicit read recovery',
    async code => {
      const api = adapter();
      const failure = new RoleError(code);
      vi.mocked(api.list).mockRejectedValueOnce(failure);
      const { root } = await show(api);
      expect(
        texts(root).find(node => node.children.join('') === failure.message)?.props
          .accessibilityRole,
      ).toBe('alert');
      expect(hasText(root, /Cambio confirmado:/)).toBe(false);
      await press(root, refreshName);
      expect(radio(root, 2)).toBeDefined();
      expect(api.selectDefault).not.toHaveBeenCalled();
    },
  );

  it.each(['forbidden', 'invalid_selection', 'service_unavailable'] as const)(
    'keeps the chosen role after definitive %s rejection with no false success',
    async code => {
      const api = adapter();
      const failure = new RoleError(code);
      vi.mocked(api.selectDefault).mockRejectedValueOnce(failure);
      const { root } = await show(api);
      await choose(root);
      await press(root, saveName);
      expect(
        texts(root).find(node => node.children.join('') === failure.message)?.props
          .accessibilityRole,
      ).toBe('alert');
      expect(hasText(root, /Cambio confirmado:/)).toBe(false);
      expect(radio(root, 2).props.accessibilityState).toMatchObject({ checked: true });
      expect(button(root, saveName).props.disabled).toBe(false);
      expect(api.list).toHaveBeenCalledTimes(1);
      await press(root, saveName);
      text(root, /Cambio confirmado:/);
      expect(api.selectDefault).toHaveBeenCalledTimes(2);
    },
  );

  it('hides private details of an unexpected read rejection', async () => {
    const api = adapter();
    vi.mocked(api.list).mockRejectedValueOnce(new Error('private-upstream-detail'));
    const { root } = await show(api);
    expect(
      texts(root).some(
        node => node.children.join('') === new RoleError('network_error').message,
      ),
    ).toBe(true);
    expect(hasText(root, /private-upstream-detail/)).toBe(false);
  });

  it.each(
    (['server', 'login'] as const).flatMap(change =>
      (['success', 'failure'] as const).map(completion => ({ change, completion })),
    ),
  )(
    'retires a mutation after $change replacement and suppresses late $completion',
    async ({ change, completion }) => {
      const api = adapter();
      const old = deferred<ServerRole>();
      vi.mocked(api.selectDefault).mockReturnValueOnce(old.promise);
      const { root, view } = await show(api);
      await choose(root);
      await press(root, saveName);
      const next = {
        ...secondRole,
        serverId: change === 'server' ? otherServerId : serverId,
        name: 'New scope',
      };
      vi.mocked(api.list).mockResolvedValue({ roles: [next], nextCursor: null });
      await act(async () => {
        if (change === 'server')
          view.render(
            <ToastProvider>
              <DefaultRolePanel serverId={otherServerId} adapter={api} />
            </ToastProvider>,
          );
        else
          setActiveSession({
            ...session,
            identity: { ...session.identity, sessionId: 'replacement-login' },
          });
      });
      expect(vi.mocked(api.selectDefault).mock.calls[0][2].aborted).toBe(true);
      expect(radio(root, 2).props.accessibilityLabel).toContain('New scope');
      expect(radio(root, 2).props.accessibilityState).toMatchObject({ checked: false });
      await act(async () => {
        if (completion === 'success') old.resolve(selectedDefault);
        else old.reject(new RoleError('default_selection_uncertain'));
      });
      expect(hasText(root, /Cambio confirmado:/)).toBe(false);
      expect(
        texts(root).some(
          node =>
            node.children.join('') ===
            new RoleError('default_selection_uncertain').message,
        ),
      ).toBe(false);
      expect(hasText(root, /posición 1/)).toBe(false);
      expect(api.selectDefault).toHaveBeenCalledTimes(1);
    },
  );

  it('aborts a pending read on leaving and observes a fresh current marker when reopened', async () => {
    const api = adapter();
    const old = deferred<RolePage>();
    vi.mocked(api.list).mockReturnValueOnce(old.promise);
    const retired = await show(api);
    await act(async () => retired.view.unmount());
    roots.splice(roots.indexOf(retired.view), 1);
    expect(vi.mocked(api.list).mock.calls[0][2].aborted).toBe(true);
    const { root } = await show(api);
    await act(async () => old.resolve({ roles: [selectedDefault], nextCursor: null }));
    text(root, /Rol predeterminado actual:.*posición 1/);
    expect(api.list).toHaveBeenCalledTimes(2);
  });
});
