import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveSession,
  RoleError,
  setActiveSession,
  type RoleMemberPage,
} from '@discordia/shared';
import {
  accountLabel,
  emptyMembers,
  memberName,
  memberService,
  namesReader,
  thirdMember,
} from '../../../../../packages/shared/src/roles/namedRoleMembers.testFixtures';
import {
  deferred,
  member,
  otherServerId,
  role,
  secondRole,
  serverId,
  session,
} from '../../../../../packages/shared/src/roles/testFixtures';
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
    Modal: host('Modal'),
    Pressable: host('Pressable'),
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    Platform: { OS: 'android' },
    StyleSheet: { create: (styles: unknown) => styles },
  };
});

const views: Root[] = [];
beforeEach(() => setActiveSession(session));
afterEach(async () => {
  for (const view of views.splice(0)) await settle(() => view.unmount());
  clearActiveSession();
});
async function settle(action: () => void) {
  await act(async () => {
    action();
    await Promise.resolve();
    await Promise.resolve();
  });
}
function texts(root: TestInstance, value: string) {
  return root.queryAll(node => node.type === 'Text' && node.children.join('') === value);
}
function control(root: TestInstance, label: string) {
  const target = root
    .queryAll(node => node.type === 'Pressable')
    .find(
      node => node.props.accessibilityLabel === label || texts(node, label).length > 0,
    );
  if (!target) throw new Error(`Control not found: ${label}`);
  return target;
}
function members(root: TestInstance) {
  const region = root.queryAll(
    node => node.type === 'View' && node.props.accessibilityLabel === 'Miembros del rol',
  )[0];
  if (!region) throw new Error('Member region not found');
  return region;
}
function memberActions(root: TestInstance) {
  return root.queryAll(
    node =>
      node.type === 'Pressable' &&
      /^Ver miembros/.test(node.props.accessibilityLabel ?? ''),
  );
}
async function click(view: Root, label: string) {
  await settle(() => {
    const target = control(view.container, label);
    if (target.props.disabled) throw new Error(`Control disabled: ${label}`);
    target.props.onPress();
  });
}
async function select(view: Root, index = 0) {
  const action = memberActions(view.container)[index];
  if (!action) throw new Error('Named Ver miembros action not found');
  await settle(() => action.props.onPress());
}
async function draft(view: Root, value: string) {
  await settle(() =>
    view.container
      .queryAll(
        node =>
          node.type === 'TextInput' && node.props.accessibilityLabel === 'Nombre del rol',
      )[0]
      .props.onChangeText(value),
  );
}
async function open(api = memberService(), reader = namesReader()) {
  const view = createRoot({ textComponentTypes: ['Text'] });
  views.push(view);
  await settle(() =>
    view.render(<RolesPanel serverId={serverId} adapter={api} namesReader={reader} />),
  );
  await click(view, 'Roles');
  expect(memberActions(view.container)).toHaveLength(2);
  return { view, api, reader };
}
function named(view: Root) {
  expect(texts(members(view.container), memberName)).toHaveLength(2);
}

type PendingStage = 'members' | 'names';
type AccessDenial = 'forbidden' | 'unavailable' | 'session_expired';

async function pendingSelection(stage: PendingStage) {
  const api = memberService();
  const reader = namesReader();
  const pendingMembers = deferred<RoleMemberPage>();
  const pendingNames = deferred<ReadonlyMap<string, string>>();
  if (stage === 'members') api.listMembers.mockReturnValueOnce(pendingMembers.promise);
  else reader.mockReturnValueOnce(pendingNames.promise);
  const { view } = await open(api, reader);
  await select(view);
  const signal =
    stage === 'members' ? api.listMembers.mock.calls[0][3] : reader.mock.calls[0][1];
  return { view, api, reader, pendingMembers, pendingNames, signal };
}

async function denySelection(
  context: Awaited<ReturnType<typeof pendingSelection>>,
  code: AccessDenial,
  source: 'catalog' | 'create',
) {
  if (source === 'catalog') {
    context.api.list.mockRejectedValueOnce(new RoleError(code));
    await click(context.view, 'Actualizar roles');
  } else {
    context.api.create.mockRejectedValueOnce(new RoleError(code));
    await draft(context.view, 'Denied creation');
    await click(context.view, 'Crear rol');
  }
  expect(texts(context.view.container, new RoleError(code).message)).toHaveLength(1);
  expect(
    context.view.container.queryAll(
      node => node.props.accessibilityLabel === 'Miembros del rol',
    ),
  ).toHaveLength(0);
}

async function recoverSelection(context: Awaited<ReturnType<typeof pendingSelection>>) {
  const fresh = memberService();
  const pending = deferred<RoleMemberPage>();
  fresh.listMembers.mockReturnValueOnce(pending.promise);
  const nameCount = context.reader.mock.calls.length;
  await settle(() =>
    context.view.render(
      <RolesPanel serverId={serverId} adapter={fresh} namesReader={context.reader} />,
    ),
  );
  if (fresh.listMembers.mock.calls.length === 0) await select(context.view);
  expect(fresh.listMembers).toHaveBeenCalledTimes(1);
  expect(context.reader).toHaveBeenCalledTimes(nameCount);
  expect(texts(context.view.container, accountLabel(member.userId))).toHaveLength(0);
  await settle(() => pending.resolve({ members: [thirdMember], nextCursor: null }));
  expect(context.reader).toHaveBeenLastCalledWith(
    [thirdMember.userId],
    expect.any(AbortSignal),
  );
  expect(texts(members(context.view.container), memberName)).toHaveLength(1);
  expect(texts(context.view.container, 'Retired')).toHaveLength(0);
  expect(texts(context.view.container, accountLabel(member.userId))).toHaveLength(0);
}

describe('Android reviewed DIS-196 regressions', () => {
  const denials = [
    ['catalog', 'forbidden'],
    ['catalog', 'unavailable'],
    ['catalog', 'session_expired'],
    ['create', 'unavailable'],
    ['create', 'session_expired'],
  ] as const;

  it.each(
    denials.flatMap(([source, code]) =>
      (['members', 'names'] as const).map(stage => ({ source, code, stage })),
    ),
  )(
    'retires pending $stage on terminal $source $code and recovers with fresh reads',
    async ({ source, code, stage }) => {
      const context = await pendingSelection(stage);
      await denySelection(context, code, source);
      expect.soft(context.signal.aborted).toBe(true);
      const nameCount = context.reader.mock.calls.length;
      await settle(() => {
        context.pendingMembers.resolve({ members: [member], nextCursor: null });
        context.pendingNames.resolve(new Map([[member.userId, 'Retired']]));
      });
      expect.soft(context.reader).toHaveBeenCalledTimes(nameCount);
      expect(texts(context.view.container, 'Retired')).toHaveLength(0);
      expect(texts(context.view.container, accountLabel(member.userId))).toHaveLength(0);
      await recoverSelection(context);
    },
  );

  it('moves the visible selection marker between equal-name role rows with accessibility selection', async () => {
    const { view, api } = await open();
    expect(role.name).toBe(secondRole.name);
    for (const selected of [0, 1]) {
      await select(view, selected);
      const rows = view.container.queryAll(
        node =>
          node.type === 'View' &&
          memberActions(node).length === 1 &&
          texts(node, role.name).length === 1,
      );
      expect(rows).toHaveLength(2);
      const actions = memberActions(view.container);
      for (const index of [0, 1]) {
        expect
          .soft(actions[index].props.accessibilityState.selected)
          .toBe(index === selected);
        expect
          .soft(texts(rows[index], 'Seleccionado'))
          .toHaveLength(index === selected ? 1 : 0);
      }
      expect.soft(texts(view.container, 'Seleccionado')).toHaveLength(1);
      expect(api.listMembers).toHaveBeenLastCalledWith(
        serverId,
        selected === 0 ? role.id : secondRole.id,
        null,
        expect.any(AbortSignal),
      );
    }
  });
});

describe('Android named role members with real Shared hooks (DIS-196)', () => {
  it('uses named controls, visible UUID-based selection, and ordered duplicate names with labelled account IDs', async () => {
    const { view, api, reader } = await open();
    expect(api.listMembers).not.toHaveBeenCalled();
    expect(reader).not.toHaveBeenCalled();
    await select(view);
    named(view);
    expect(memberActions(view.container)[0].props.accessibilityState).toMatchObject({
      selected: true,
    });
    expect(texts(members(view.container), `Miembros de ${role.name}`)).toHaveLength(1);
    const labels = members(view.container).queryAll(
      node => node.type === 'Text' && node.children.join('').startsWith('ID de cuenta: '),
    );
    expect(labels.map(node => node.children.join(''))).toEqual([
      accountLabel(member.userId),
      accountLabel(thirdMember.userId),
    ]);
    expect(api.listMembers).toHaveBeenCalledExactlyOnceWith(
      serverId,
      role.id,
      null,
      expect.any(AbortSignal),
    );
    await select(view, 1);
    expect(api.listMembers).toHaveBeenLastCalledWith(
      serverId,
      secondRole.id,
      null,
      expect.any(AbortSignal),
    );
  });

  it('announces loading, retains scrolling and font scaling, and shows empty only after success', async () => {
    const api = memberService();
    const pending = deferred<RoleMemberPage>();
    api.listMembers.mockReturnValueOnce(pending.promise);
    const { view } = await open(api);
    await select(view);
    expect(texts(view.container, emptyMembers)).toHaveLength(0);
    expect(members(view.container).props.accessibilityState).toMatchObject({
      busy: true,
    });
    const status = texts(view.container, 'Cargando miembros…')[0];
    expect(status.props.accessibilityLiveRegion).toBe('polite');
    expect(
      view.container.queryAll(node => node.type === 'ScrollView').length,
    ).toBeGreaterThan(0);
    await settle(() => pending.resolve({ members: [], nextCursor: null }));
    expect(texts(view.container, emptyMembers)).toHaveLength(1);
    for (const text of members(view.container).queryAll(node => node.type === 'Text'))
      expect(text.props.allowFontScaling).not.toBe(false);
  });

  it('keeps safe initial failure distinct from empty and retries the membership read', async () => {
    const api = memberService();
    api.listMembers.mockRejectedValueOnce(new Error('private-provider-detail'));
    const { view } = await open(api);
    await select(view);
    expect(texts(view.container, new RoleError('network_error').message)).toHaveLength(1);
    expect(texts(view.container, emptyMembers)).toHaveLength(0);
    expect(texts(view.container, 'private-provider-detail')).toHaveLength(0);
    await click(view, 'Actualizar miembros');
    named(view);
  });

  it('loads one continuation per press with disabled pending controls and partial/completed feedback', async () => {
    const api = memberService();
    const more = deferred<RoleMemberPage>();
    api.listMembers
      .mockResolvedValueOnce({ members: [member], nextCursor: member.membershipId })
      .mockReturnValueOnce(more.promise);
    const { view } = await open(api);
    await select(view);
    expect(texts(view.container, 'Lista parcial de miembros.')).toHaveLength(1);
    expect(api.listMembers).toHaveBeenCalledTimes(1);
    await click(view, 'Cargar más miembros');
    expect(control(view.container, 'Cargando más miembros…').props.disabled).toBe(true);
    await settle(() => more.resolve({ members: [thirdMember], nextCursor: null }));
    named(view);
    expect(texts(view.container, 'Lista completa de miembros.')).toHaveLength(1);
    expect(api.listMembers).toHaveBeenCalledTimes(2);
    expect(api.listMembers).toHaveBeenLastCalledWith(
      serverId,
      role.id,
      member.membershipId,
      expect.any(AbortSignal),
    );
  });

  it.each(['network_error', 'service_unavailable'] as const)(
    'keeps named stale data on %s and replaces it after explicit refresh',
    async code => {
      const { view, api } = await open();
      await select(view);
      named(view);
      api.listMembers
        .mockRejectedValueOnce(new RoleError(code))
        .mockResolvedValueOnce({ members: [], nextCursor: null });
      await click(view, 'Actualizar miembros');
      named(view);
      expect(texts(view.container, 'Miembros desactualizados.')).toHaveLength(1);
      expect(texts(view.container, new RoleError(code).message)).toHaveLength(1);
      expect(texts(view.container, emptyMembers)).toHaveLength(0);
      await click(view, 'Actualizar miembros');
      expect(texts(view.container, memberName)).toHaveLength(0);
      expect(texts(view.container, emptyMembers)).toHaveLength(1);
    },
  );

  it.each(
    (['forbidden', 'unavailable', 'session_expired'] as const).flatMap(code =>
      (['refresh', 'continuation'] as const).map(operation => [code, operation] as const),
    ),
  )(
    'clears protected members on %s during %s and exposes accessible feedback',
    async (code, operation) => {
      const api = memberService();
      if (operation === 'continuation')
        api.listMembers.mockResolvedValueOnce({
          members: [member, thirdMember],
          nextCursor: thirdMember.membershipId,
        });
      const { view } = await open(api);
      await select(view);
      named(view);
      api.listMembers.mockRejectedValueOnce(new RoleError(code));
      await click(
        view,
        operation === 'refresh' ? 'Actualizar miembros' : 'Cargar más miembros',
      );
      const feedback = texts(view.container, new RoleError(code).message)[0];
      expect(feedback).toBeDefined();
      expect(feedback.props.accessibilityRole).toBe('alert');
      expect(texts(view.container, accountLabel(member.userId))).toHaveLength(0);
      expect(texts(view.container, accountLabel(thirdMember.userId))).toHaveLength(0);
      expect(texts(view.container, emptyMembers)).toHaveLength(0);
    },
  );

  it('stops invalid-cursor continuation while retaining observations and supports first-page recovery', async () => {
    const api = memberService();
    api.listMembers
      .mockResolvedValueOnce({ members: [member], nextCursor: member.membershipId })
      .mockRejectedValueOnce(new RoleError('invalid_cursor'));
    const { view } = await open(api);
    await select(view);
    await click(view, 'Cargar más miembros');
    expect(texts(view.container, new RoleError('invalid_cursor').message)).toHaveLength(
      1,
    );
    expect(texts(view.container, accountLabel(member.userId))).toHaveLength(1);
    expect(texts(view.container, 'Cargar más miembros')).toHaveLength(0);
    await click(view, 'Actualizar miembros');
    named(view);
    expect(api.listMembers).toHaveBeenLastCalledWith(
      serverId,
      role.id,
      null,
      expect.any(AbortSignal),
    );
  });

  it.each(['omission', 'failure'] as const)(
    'keeps fallback rows on name %s and retries names without re-reading assignments',
    async mode => {
      const reader = namesReader();
      if (mode === 'omission')
        reader.mockResolvedValueOnce(new Map([[member.userId, 'Known']]));
      else reader.mockRejectedValueOnce(new Error('private-name-provider'));
      const { view, api } = await open(memberService(), reader);
      await select(view);
      expect(texts(view.container, 'Nombre no disponible').length).toBeGreaterThan(0);
      expect(texts(view.container, accountLabel(thirdMember.userId))).toHaveLength(1);
      expect(texts(view.container, 'private-name-provider')).toHaveLength(0);
      await click(view, 'Reintentar nombres');
      expect(texts(view.container, 'Nombre no disponible')).toHaveLength(0);
      expect(reader).toHaveBeenCalledTimes(2);
      expect(api.listMembers).toHaveBeenCalledTimes(1);
    },
  );

  it('preserves selection through catalog paging and first-page refresh absence', async () => {
    const api = memberService();
    api.list
      .mockResolvedValueOnce({ roles: [role], nextCursor: role.id })
      .mockResolvedValueOnce({ roles: [secondRole], nextCursor: null })
      .mockResolvedValueOnce({ roles: [role], nextCursor: role.id });
    const view = createRoot({ textComponentTypes: ['Text'] });
    views.push(view);
    const reader = namesReader();
    await settle(() =>
      view.render(<RolesPanel serverId={serverId} adapter={api} namesReader={reader} />),
    );
    await click(view, 'Roles');
    await select(view);
    await click(view, 'Cargar más roles');
    expect(api.listMembers).toHaveBeenCalledTimes(1);
    await select(view, 1);
    named(view);
    await click(view, 'Actualizar roles');
    expect(memberActions(view.container)).toHaveLength(1);
    expect(texts(members(view.container), `Miembros de ${secondRole.name}`)).toHaveLength(
      1,
    );
    named(view);
    expect(api.listMembers).toHaveBeenCalledTimes(2);
    expect(reader).toHaveBeenCalledTimes(2);
  });

  it.each(['members', 'names'] as const)(
    'cancels %s on Android Back and reopens with cleared selection and retained create draft',
    async stage => {
      const api = memberService();
      const reader = namesReader();
      const lateMembers = deferred<RoleMemberPage>();
      const lateNames = deferred<ReadonlyMap<string, string>>();
      if (stage === 'members') api.listMembers.mockReturnValueOnce(lateMembers.promise);
      else reader.mockReturnValueOnce(lateNames.promise);
      const { view } = await open(api, reader);
      await draft(view, 'Retain draft');
      await select(view);
      await settle(() =>
        view.container.queryAll(node => node.type === 'Modal')[0].props.onRequestClose(),
      );
      const signal =
        stage === 'members' ? api.listMembers.mock.calls[0][3] : reader.mock.calls[0][1];
      expect(signal.aborted).toBe(true);
      await settle(() => {
        lateMembers.resolve({ members: [member], nextCursor: null });
        lateNames.resolve(new Map([[member.userId, 'Retired']]));
      });
      await click(view, 'Roles');
      expect(texts(view.container, accountLabel(member.userId))).toHaveLength(0);
      expect(texts(view.container, 'Retired')).toHaveLength(0);
      expect(
        view.container.queryAll(node => node.type === 'TextInput')[0].props.value,
      ).toBe('Retain draft');
      expect(api.listMembers).toHaveBeenCalledTimes(1);
      await select(view);
      named(view);
      expect(api.listMembers).toHaveBeenCalledTimes(2);
    },
  );

  it('preserves uncertain creation across member viewing and closing', async () => {
    const api = memberService();
    api.create.mockRejectedValueOnce(new RoleError('creation_uncertain'));
    const { view } = await open(api);
    await draft(view, 'Uncertain draft');
    await click(view, 'Crear rol');
    await select(view);
    named(view);
    await click(view, 'Cerrar roles');
    await click(view, 'Roles');
    expect(control(view.container, 'Crear rol').props.disabled).toBe(true);
    expect(api.create).toHaveBeenCalledTimes(1);
  });

  it.each(['server', 'login', 'user', 'logout'] as const)(
    'clears selection and cancels names after %s changes',
    async change => {
      const reader = namesReader();
      const late = deferred<ReadonlyMap<string, string>>();
      reader.mockReturnValueOnce(late.promise);
      const { view, api } = await open(memberService(), reader);
      await select(view);
      await settle(() => {
        if (change === 'server')
          view.render(
            <RolesPanel serverId={otherServerId} adapter={api} namesReader={reader} />,
          );
        else if (change === 'logout') clearActiveSession();
        else
          setActiveSession({
            ...session,
            identity: {
              ...session.identity,
              ...(change === 'login'
                ? { sessionId: 'new-login' }
                : { userId: 'new-user' }),
            },
          });
      });
      expect(reader.mock.calls[0][1].aborted).toBe(true);
      await settle(() => late.resolve(new Map([[member.userId, 'Retired']])));
      expect(texts(view.container, 'Retired')).toHaveLength(0);
      expect(texts(view.container, accountLabel(member.userId))).toHaveLength(0);
      expect(api.listMembers).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps selection and resolved names through same-login token renewal', async () => {
    const { view, api, reader } = await open();
    await select(view);
    named(view);
    await settle(() => setActiveSession({ ...session, accessToken: 'renewed' }));
    named(view);
    expect(api.listMembers).toHaveBeenCalledTimes(1);
    expect(reader).toHaveBeenCalledTimes(1);
  });

  it.each(['members', 'names'] as const)(
    'retires pending %s when selecting another role with the same name',
    async stage => {
      const api = memberService();
      const reader = namesReader();
      const oldMembers = deferred<RoleMemberPage>();
      const oldNames = deferred<ReadonlyMap<string, string>>();
      if (stage === 'members') api.listMembers.mockReturnValueOnce(oldMembers.promise);
      else reader.mockReturnValueOnce(oldNames.promise);
      const { view } = await open(api, reader);
      await select(view);
      await select(view, 1);
      named(view);
      expect(api.listMembers).toHaveBeenLastCalledWith(
        serverId,
        secondRole.id,
        null,
        expect.any(AbortSignal),
      );
      expect(
        stage === 'members'
          ? api.listMembers.mock.calls[0][3].aborted
          : reader.mock.calls[0][1].aborted,
      ).toBe(true);
      await settle(() => {
        oldMembers.resolve({ members: [], nextCursor: null });
        oldNames.resolve(new Map([[member.userId, 'Retired']]));
      });
      named(view);
      expect(texts(view.container, 'Retired')).toHaveLength(0);
      expect(texts(view.container, emptyMembers)).toHaveLength(0);
    },
  );
});
