import { fakeLiveGateway } from '../../../../../packages/shared/src/live/liveGateway.test-support';
import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LiveGatewayProvider,
  clearActiveSession,
  setActiveSession,
  ModerationError,
} from '@discordia/shared';
import { AccessibilityInfo } from 'react-native';
import {
  adapterFixture,
  auditEntry,
  page,
  banResult,
  userId,
  serverId,
  session,
} from '../../../../../packages/shared/src/moderation/testFixtures';
import { ModerationPanel } from './ModerationPanel';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('../../core/config', () => ({
  loadMobileConfig: () => ({ apiBaseUrl: 'https://gateway.test' }),
}));
const nativeEvents = vi.hoisted(() => ({
  foreground: null as null | ((state: string) => void),
  focus: null as null | (() => void),
}));
vi.mock('expo-router', async () => {
  const { useEffect } = await import('react');
  return {
    useFocusEffect: (callback: () => void) => {
      nativeEvents.focus = callback;
      useEffect(callback, [callback]);
    },
  };
});
vi.mock('react-native', async () => {
  const { nativePresentation } = await import('../../../tests/nativePresentation');
  const host = (name: string) =>
    function MockHost({
      children,
      ...props
    }: PropsWithChildren<Record<string, unknown>>) {
      return createElement(name, props, children);
    };
  return {
    ...nativePresentation,
    Modal: ({
      visible,
      children,
      ...props
    }: PropsWithChildren<{ visible: boolean; onRequestClose?: () => void }>) =>
      visible ? createElement('Modal', props, children) : null,
    AppState: {
      addEventListener: (_event: string, callback: (state: string) => void) => {
        nativeEvents.foreground = callback;
        return {
          remove: () => {
            nativeEvents.foreground = null;
          },
        };
      },
    },
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    Pressable: host('Pressable'),
    View: host('View'),
    ActivityIndicator: host('ActivityIndicator'),
    StyleSheet: { create: (styles: unknown) => styles },
  };
});
const roots: Root[] = [];
const refresh = vi.fn();
const texts = (root: TestInstance) => root.queryAll(node => node.type === 'Text');
function button(root: TestInstance, label: string) {
  const found = root
    .queryAll(node => node.type === 'Pressable')
    .find(
      node =>
        node.props.accessibilityLabel === label ||
        texts(node).some(text => text.children.join('') === label),
    );
  if (!found) throw new Error(`Button missing: ${label}`);
  return found;
}
async function press(root: TestInstance, label: string) {
  await act(async () => {
    const target = button(root, label);
    if (!target.props.disabled) target.props.onPress();
  });
}
/** A session socket the test can use to ask the panel for a re-read. */
const live = fakeLiveGateway();
async function show(adapter = adapterFixture(), enabled = true) {
  const view = createRoot({ textComponentTypes: ['Text'] });
  roots.push(view);
  await act(async () =>
    view.render(
      <LiveGatewayProvider gateway={live.gateway}>
        <ModerationPanel
          serverId={serverId}
          adapter={adapter}
          enabled={enabled}
          refreshNavigation={refresh}
        />
      </LiveGatewayProvider>,
    ),
  );
  return { root: view.container, adapter };
}
beforeEach(() => {
  setActiveSession(session);
  refresh.mockReset();
  vi.mocked(AccessibilityInfo.announceForAccessibility).mockClear();
});
afterEach(async () => {
  await act(async () => {
    roots.splice(0).forEach(root => root.unmount());
    clearActiveSession();
  });
});

async function expandMember(root: TestInstance, label = 'Alex') {
  await press(root, label);
}
const field = (root: TestInstance, label: string) =>
  root.queryAll(
    node => node.type === 'TextInput' && node.props.accessibilityLabel === label,
  )[0];

describe('Inline Android moderation', () => {
  it('shows searchable compact members and no modal opener', async () => {
    const { root } = await show();
    expect(field(root, 'Buscar miembro para moderar')).toBeDefined();
    expect(root.queryAll(node => node.type === 'Modal')).toHaveLength(0);
    await expandMember(root);
    expect(button(root, 'Banear a Alex')).toBeDefined();
  });
  it('hides management actions without capability', async () => {
    const { root, adapter } = await show(adapterFixture(), false);
    expect(root.queryAll(node => node.type === 'Pressable')).toHaveLength(0);
    expect(adapter.list).not.toHaveBeenCalled();
  });
  it('applies a duration from the inline mute form to the exact membership', async () => {
    const { root, adapter } = await show();
    await expandMember(root);
    await press(root, 'Silenciar a Alex');
    await act(async () =>
      field(root, 'Duración del mute en minutos').props.onChangeText('30'),
    );
    await press(root, 'Aplicar mute');
    expect(vi.mocked(adapter.applyMute).mock.calls[0][1]).toMatchObject({
      membershipId: page.members[0].membershipId,
      reason: null,
    });
  });
  it('cancels an inline ban without sending a request', async () => {
    const { root, adapter } = await show();
    await expandMember(root);
    await press(root, 'Banear a Alex');
    await press(root, 'Cancelar');
    expect(adapter.ban).not.toHaveBeenCalled();
    expect(button(root, 'Banear a Alex')).toBeDefined();
  });
  it('sends a confirmed ban with the captured target and refreshes navigation', async () => {
    const { root, adapter } = await show();
    await expandMember(root);
    await press(root, 'Banear a Alex');
    await press(root, 'Banear miembro');
    expect(vi.mocked(adapter.ban).mock.calls[0][1]).toMatchObject({ userId });
    expect(refresh).toHaveBeenCalled();
  });
  it.each(['forbidden', 'uncertain'] as const)(
    'keeps safe %s ban feedback without automatic replay',
    async code => {
      const adapter = adapterFixture();
      vi.mocked(adapter.ban).mockRejectedValueOnce(new ModerationError(code));
      const { root } = await show(adapter);
      await expandMember(root);
      await press(root, 'Banear a Alex');
      await press(root, 'Banear miembro');
      expect(
        texts(root).some(node =>
          node.children.join('').includes(new ModerationError(code).message),
        ),
      ).toBe(true);
      expect(adapter.ban).toHaveBeenCalledTimes(1);
      if (code === 'uncertain')
        expect(button(root, 'Reintentar la misma acción')).toBeDefined();
    },
  );
  it('disables unnamed targets while retaining name recovery', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.names).mockResolvedValue(new Map());
    const { root } = await show(adapter);
    await expandMember(root, 'Nombre no disponible');
    expect(button(root, 'Banear a ').props.disabled).toBe(true);
    expect(button(root, 'Reintentar nombres')).toBeDefined();
  });
  it('loads active bans only on selection and cancels revocation inline', async () => {
    const { root, adapter } = await show();
    expect(adapter.listBans).not.toHaveBeenCalled();
    await press(root, 'Baneos activos');
    await press(root, 'Revocar baneo de Alex');
    expect(root.queryAll(node => node.type === 'Modal')).toHaveLength(0);
    await press(root, 'Cancelar');
    expect(adapter.revokeBan).not.toHaveBeenCalled();
  });
  it('shows the audit log with TalkBack context and no retry while it is healthy', async () => {
    const { root, adapter } = await show();
    expect(adapter.listAudit).not.toHaveBeenCalled();
    await press(root, 'Registro de auditoría');
    expect(texts(root).some(node => node.children.join('') === 'Usuario baneado')).toBe(
      true,
    );
    const entry = root
      .queryAll(node => node.type === 'View')
      .find(node =>
        String(node.props.accessibilityLabel).includes(auditEntry.actorUserId),
      );
    expect(entry?.props.accessibilityLabel).toContain(auditEntry.targetUserId);
    expect(
      texts(root).some(node => node.children.join('') === 'Reintentar registro'),
    ).toBe(false);
    expect(AccessibilityInfo.announceForAccessibility).toHaveBeenCalledWith(
      '1 acciones de moderación visibles.',
    );
  });
  it('clears Android audit rows when Servers denies a refreshed read', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.listAudit)
      .mockResolvedValueOnce({ serverId, entries: [auditEntry], nextCursor: null })
      .mockRejectedValueOnce(new ModerationError('forbidden'));
    const { root } = await show(adapter);
    await press(root, 'Registro de auditoría');
    await act(async () => live.resync());
    expect(texts(root).some(node => node.children.join('') === 'Usuario baneado')).toBe(
      false,
    );
    expect(refresh).toHaveBeenCalled();
    expect(AccessibilityInfo.announceForAccessibility).toHaveBeenCalledWith(
      new ModerationError('forbidden').message,
    );
  });
  it('revokes the retained ban ID including a UUID-only target', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.names).mockResolvedValue(new Map());
    const { root } = await show(adapter);
    await press(root, 'Baneos activos');
    await press(root, `Revocar baneo de ${userId}`);
    await press(root, 'Revocar baneo');
    expect(vi.mocked(adapter.revokeBan).mock.calls[0].slice(0, 2)).toEqual([
      serverId,
      banResult().id,
    ]);
  });
  it('reads the ban catalog once and not again when the app returns to the foreground', async () => {
    const { root, adapter } = await show();
    await press(root, 'Baneos activos');
    const initial = vi.mocked(adapter.listBans).mock.calls.length;
    await act(async () => nativeEvents.foreground?.('active'));
    expect(vi.mocked(adapter.listBans).mock.calls.length).toBe(initial);
    expect(adapter.revokeBan).not.toHaveBeenCalled();
  });
});

describe('Android moderation reports', () => {
  it('renders stable identities and confirms review without another moderation action', async () => {
    const { root, adapter } = await show();
    expect(adapter.listReports).not.toHaveBeenCalled();
    await press(root, 'Reportes');
    expect(
      texts(root).some(node => node.children.join('').includes('Repeated harassment')),
    ).toBe(true);
    expect(
      texts(root).some(node => node.children.join('').includes(session.identity.userId)),
    ).toBe(true);
    await press(root, 'Marcar como revisado');
    await press(root, 'Confirmar revisado');
    expect(adapter.resolveReport).toHaveBeenCalledTimes(1);
    expect(adapter.ban).not.toHaveBeenCalled();
    expect(adapter.applyMute).not.toHaveBeenCalled();
    expect(
      texts(root).some(node =>
        node.children.join('').includes('Reporte marcado como revisado'),
      ),
    ).toBe(true);
  });

  it('retains an uncertain dismissal for an explicit TalkBack-sized retry', async () => {
    const adapter = adapterFixture();
    vi.mocked(adapter.resolveReport!).mockRejectedValueOnce(
      new ModerationError('uncertain'),
    );
    const { root } = await show(adapter);
    await press(root, 'Reportes');
    await press(root, 'Descartar reporte');
    await press(root, 'Confirmar descartado');
    expect(button(root, 'Reintentar la misma resolución')).toBeDefined();
    expect(adapter.resolveReport).toHaveBeenCalledTimes(1);
  });
});

describe('Android member expulsion', () => {
  it('requires confirmation and cancels without dispatch', async () => {
    const { root, adapter } = await show();
    await expandMember(root);
    await press(root, 'Expulsar a Alex');
    expect(
      texts(root).some(node => node.children.join('').includes('otra invitación válida')),
    ).toBe(true);
    expect(adapter.kick).not.toHaveBeenCalled();
    await press(root, 'Cancelar expulsión');
    expect(adapter.kick).not.toHaveBeenCalled();
    await press(root, 'Expulsar a Alex');
    await press(root, 'Expulsar miembro');
    expect(adapter.kick).toHaveBeenCalledWith(
      serverId,
      page.members[0].membershipId,
      expect.any(AbortSignal),
    );
    expect(
      texts(root).some(node => node.children.join('').includes('miembro fue expulsado')),
    ).toBe(true);
  });
  it('offers an explicit same-incarnation retry after uncertainty', async () => {
    const { root, adapter } = await show();
    vi.mocked(adapter.kick!).mockRejectedValueOnce(new ModerationError('uncertain'));
    await expandMember(root);
    await press(root, 'Expulsar a Alex');
    await press(root, 'Expulsar miembro');
    expect(adapter.kick).toHaveBeenCalledTimes(1);
    expect(button(root, 'Reintentar esta expulsión')).toBeDefined();
    expect(button(root, 'Banear a Alex').props.disabled).toBe(true);
    await press(root, 'Reintentar esta expulsión');
    expect(vi.mocked(adapter.kick!).mock.calls.map(call => call[1])).toEqual([
      page.members[0].membershipId,
      page.members[0].membershipId,
    ]);
  });
});
