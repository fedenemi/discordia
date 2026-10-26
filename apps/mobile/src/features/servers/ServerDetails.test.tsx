import { act, createElement, type PropsWithChildren } from 'react';
import { createRoot, type Root, type TestInstance } from 'test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ServerError,
  clearActiveSession,
  setActiveSession,
  type ServerDetail,
} from '@discordia/shared';
import {
  defaultRole,
  role,
  session,
} from '../../../../../packages/shared/src/roles/testFixtures';
import { ChannelRoute, ServerDetails } from './ServerViews';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const navigationState = vi.hoisted(() => ({
  last: undefined as undefined | { retry: () => void },
}));
vi.mock('@discordia/shared', async importOriginal => {
  const actual = await importOriginal<typeof import('@discordia/shared')>();
  return {
    ...actual,
    useServerDetail(...args: Parameters<typeof actual.useServerDetail>) {
      const state = actual.useServerDetail(...args);
      navigationState.last = state;
      return state;
    },
  };
});

const adapter = vi.hoisted(() => ({
  open: vi.fn(),
  updateChannel: vi.fn(),
  createCategory: vi.fn(),
  moveChannel: vi.fn(),
  reorderNavigation: vi.fn(),
  deleteChannel: vi.fn(),
}));

const rolesAdapter = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  selectDefault: vi.fn(),
  replacePermissions: vi.fn(),
  listMembers: vi.fn(),
}));
const roleMemberNamesReader = vi.hoisted(() => vi.fn(async () => new Map()));
vi.mock('../../core/mobileRolesAdapter', () => ({
  mobileRolesAdapter: rolesAdapter,
  mobileChannelRoleOverridesAdapter: {},
  mobileRoleMemberNamesReader: roleMemberNamesReader,
}));
vi.mock('../../core/mobileServersAdapter', () => ({ mobileServersAdapter: adapter }));
vi.mock('./InvitationsPanel', () => ({ InvitationsPanel: () => null }));
vi.mock('../voice/VoiceChannel', () => ({
  VoiceChannel: (props: Record<string, unknown>) => createElement('VoiceRoom', props),
}));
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
    BackHandler: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
    ActivityIndicator: host('ActivityIndicator'),
    Image: host('Image'),
    FlatList: host('FlatList'),
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    // Match Android's unmount of hidden Modal children.
    Modal: ({
      visible,
      children,
      ...props
    }: PropsWithChildren<Record<string, unknown>>) =>
      visible ? createElement('Modal', { visible, ...props }, children) : null,
    Platform: { OS: 'android' },
    Pressable: host('Pressable'),
    ScrollView: host('ScrollView'),
    Text: host('Text'),
    TextInput: host('TextInput'),
    View: host('View'),
    StyleSheet: { create: (styles: unknown) => styles },
  };
});

const channel = {
  id: 'channel-1',
  name: 'general',
  kind: 'text',
  position: 0,
  version: 1,
} as const;
const detail: ServerDetail = {
  id: 'server-1',
  name: 'Community',
  ownerMembershipId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  orderVersion: '1',
  canDeleteChannels: true,
  categories: [],
  channels: [channel],
};

function findText(root: TestInstance, value: string) {
  return root
    .queryAll(node => node.type === 'Text')
    .find(node => node.children.join('') === value);
}

function button(root: TestInstance, title: string) {
  const target = root
    .queryAll(node => node.type === 'Pressable')
    .find(node => node.props.accessibilityLabel === title || findText(node, title));
  if (!target) throw new Error(`Button not found: ${title}`);
  return target;
}

async function press(root: TestInstance, title: string) {
  await act(async () => {
    const target = button(root, title);
    if (target.props.disabled) throw new Error(`Button is disabled: ${title}`);
    target.props.onPress();
    await Promise.resolve();
  });
}

async function manage(root: TestInstance, section: string) {
  if (!button(root, 'Administrar servidor').props.accessibilityState.expanded)
    await press(root, 'Administrar servidor');
  await press(root, section);
}

async function enterName(root: TestInstance, name: string) {
  await act(async () => {
    const input = root
      .queryAll(node => node.type === 'TextInput')
      .find(
        node =>
          node.props.accessibilityLabel ===
          'Nombre del canal para confirmar la eliminación',
      );
    if (!input) throw new Error('Confirmation field not found');
    input.props.onChangeText(name);
  });
}

async function enterEditField(root: TestInstance, label: string, value: string) {
  await act(async () => {
    const input = root
      .queryAll(node => node.type === 'TextInput')
      .find(node => node.props.accessibilityLabel === label);
    if (!input) throw new Error(`Field not found: ${label}`);
    input.props.onChangeText(value);
  });
}

async function enterCategoryName(root: TestInstance, name: string) {
  await act(async () => {
    const input = root
      .queryAll(node => node.type === 'TextInput')
      .find(node => node.props.accessibilityLabel === 'Nombre de la sección');
    if (!input) throw new Error('Category field not found');
    input.props.onChangeText(name);
  });
}

async function render() {
  const view: Root = createRoot({ textComponentTypes: ['Text'] });
  await act(async () =>
    view.render(<ServerDetails id="server-1" back={vi.fn()} openChannel={vi.fn()} />),
  );
  await manage(view.container, 'Canales');
  return view;
}

beforeEach(() => {
  setActiveSession(session);
  rolesAdapter.list.mockReset().mockResolvedValue({
    roles: [{ ...defaultRole, serverId: detail.id }],
    nextCursor: null,
  });
  rolesAdapter.listMembers.mockResolvedValue({ members: [], nextCursor: null });
  rolesAdapter.create.mockReset();
  rolesAdapter.selectDefault.mockReset();
  rolesAdapter.replacePermissions.mockReset();
  adapter.open.mockReset().mockResolvedValue(detail);
  adapter.updateChannel.mockReset();
  adapter.createCategory.mockReset();
  adapter.moveChannel.mockReset();
  adapter.reorderNavigation.mockReset();
  adapter.deleteChannel.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  clearActiveSession();
  vi.clearAllMocks();
});

it.each(['detail', 'channel'] as const)(
  'withdraws a denied %s frame once across parent refreshes',
  async kind => {
    adapter.open.mockRejectedValue(new ServerError('No disponible', false, true));
    const first = vi.fn();
    const replacement = vi.fn();
    const view = createRoot({ textComponentTypes: ['Text'] });
    const frame = (unavailable: typeof first) =>
      kind === 'detail' ? (
        <ServerDetails
          id={detail.id}
          back={vi.fn()}
          openChannel={vi.fn()}
          unavailable={unavailable}
        />
      ) : (
        <ChannelRoute
          serverId={detail.id}
          channelId={channel.id}
          messagesAdapter={{ connect: vi.fn() }}
          back={vi.fn()}
          unavailable={unavailable}
        />
      );
    await act(async () => view.render(frame(first)));
    expect(first).toHaveBeenCalledExactlyOnceWith(detail.id, undefined);
    await act(async () => view.render(frame(replacement)));
    expect(replacement).not.toHaveBeenCalled();
    expect(adapter.open).toHaveBeenCalledTimes(1);
    await act(async () => view.unmount());
  },
);

describe('Mobile server details, categories, and channel administration', () => {
  it('offers channel permissions independently of deletion in Channels management', async () => {
    setActiveSession(session);
    adapter.open.mockResolvedValue({
      ...detail,
      canDeleteChannels: false,
      canManageChannelPermissions: true,
    });
    const view = await render();
    await manage(view.container, 'Canales');
    expect(button(view.container, 'Permisos por canal').props.disabled).not.toBe(true);
    await act(async () => view.unmount());
  });
  it('renders safe empty navigation without category names or channel entry controls', async () => {
    adapter.open.mockResolvedValue({ ...detail, channels: [], categories: [] });
    const view = await render();
    expect(findText(view.container, 'No hay canales disponibles.')).toBeDefined();
    expect(
      view.container.queryAll(
        node =>
          node.type === 'Pressable' &&
          String(node.props.accessibilityLabel ?? '').startsWith('Abrir canal'),
      ),
    ).toHaveLength(0);
    await act(async () => view.unmount());
  });
  it('opens Roles with the native adapter for a member and preserves back navigation', async () => {
    setActiveSession(session);
    adapter.open.mockResolvedValue({ ...detail, canDeleteChannels: false });
    rolesAdapter.list.mockResolvedValue({
      roles: [{ ...role, serverId: detail.id }],
      nextCursor: null,
    });
    const back = vi.fn();
    const view = createRoot({ textComponentTypes: ['Text'] });
    await act(async () =>
      view.render(<ServerDetails id={detail.id} back={back} openChannel={vi.fn()} />),
    );
    await manage(view.container, 'Roles y permisos');
    expect(findText(view.container, role.name)).toBeDefined();
    expect(rolesAdapter.list).toHaveBeenCalledExactlyOnceWith(
      detail.id,
      null,
      expect.any(AbortSignal),
    );
    expect(button(view.container, 'Crear rol').props.disabled).not.toBe(true);
    await press(view.container, 'Volver a los canales');
    expect(back).not.toHaveBeenCalled();
    expect(rolesAdapter.create).not.toHaveBeenCalled();
    await act(async () => view.unmount());
  });
  it('renders the stored server icon and falls back to initials on failure', async () => {
    const uri = 'https://images.example.test/server.png';
    adapter.open.mockResolvedValue({ ...detail, iconUrl: uri });
    const view = await render();
    const images = view.container.queryAll(node => node.type === 'Image');
    expect(images).toHaveLength(1);
    expect(images[0].props.source).toEqual({ uri });
    await act(async () => images[0].props.onError());
    expect(findText(view.container, 'CO')).toBeDefined();
    await act(async () => view.unmount());
  });

  it('opens voice navigation and supplies the selected room to the native screen', async () => {
    adapter.open.mockResolvedValue({
      ...detail,
      channels: [{ id: 'voice-1', name: 'Sala', kind: 'voice', position: 0, version: 1 }],
    });
    const openChannel = vi.fn();
    const view = createRoot({ textComponentTypes: ['Text'] });
    await act(async () =>
      view.render(
        <ServerDetails id="server-1" back={vi.fn()} openChannel={openChannel} />,
      ),
    );
    await press(view.container, 'Abrir canal Sala');
    expect(openChannel).toHaveBeenCalledWith('voice-1');
    await act(async () =>
      view.render(
        <ChannelRoute
          serverId="server-1"
          channelId="voice-1"
          messagesAdapter={{ connect: vi.fn() }}
          back={vi.fn()}
        />,
      ),
    );
    const voice = view.container.queryAll(node => node.type === 'VoiceRoom')[0];
    expect(voice.props).toMatchObject({
      serverId: 'server-1',
      channelId: 'voice-1',
      channelName: 'Sala',
    });
    await act(async () => view.unmount());
  });
  it('keeps the voice view and shows feedback after a transient navigation failure', async () => {
    adapter.open.mockResolvedValue({
      ...detail,
      channels: [{ id: 'voice-1', name: 'Sala', kind: 'voice', position: 0, version: 1 }],
    });
    const view = createRoot({ textComponentTypes: ['Text'] });
    await act(async () =>
      view.render(
        <ChannelRoute
          serverId="server-1"
          channelId="voice-1"
          messagesAdapter={{ connect: vi.fn() }}
          back={vi.fn()}
        />,
      ),
    );
    adapter.open.mockRejectedValueOnce(new ServerError('Temporary navigation failure'));
    await act(async () => navigationState.last!.retry());
    expect(findText(view.container, 'Temporary navigation failure')).toBeDefined();
    const voice = view.container.queryAll(node => node.type === 'VoiceRoom')[0];
    expect(voice.props).toMatchObject({ channelId: 'voice-1', entryDisabled: true });
    await act(async () => view.unmount());
  });
  it('hides deletion without the current Servers capability', async () => {
    adapter.open.mockResolvedValue({ ...detail, canDeleteChannels: false });
    const view = await render();
    expect(findText(view.container, 'General')).toBeDefined();
    expect(findText(view.container, 'general')).toBeDefined();
    expect(
      view.container.queryAll(
        node =>
          node.type === 'Pressable' &&
          node.props.accessibilityLabel === 'Eliminar canal general',
      ),
    ).toHaveLength(0);
    expect(
      view.container.queryAll(
        node =>
          node.type === 'Pressable' &&
          (node.props.accessibilityLabel === 'Crear sección' ||
            node.props.accessibilityLabel === 'Mover canal general'),
      ),
    ).toHaveLength(0);
    await act(async () => view.unmount());
  });

  it('renders General first and preserves category and channel order from Servers', async () => {
    adapter.open.mockResolvedValue({
      ...detail,
      categories: [
        { id: 'category-2', name: 'Proyectos', position: 0 },
        { id: 'category-1', name: 'Equipo', position: 1 },
      ],
      channels: [
        { ...channel, id: 'general-1', name: 'Sala general', position: 0 },
        {
          ...channel,
          id: 'project-2',
          name: 'Entrega',
          categoryId: 'category-2',
          position: 0,
        },
        {
          ...channel,
          id: 'project-1',
          name: 'Diseño',
          kind: 'voice',
          categoryId: 'category-2',
          position: 1,
        },
        {
          ...channel,
          id: 'team-1',
          name: 'Coordinación',
          categoryId: 'category-1',
          position: 0,
        },
      ],
    });
    const view = await render();
    const labels = view.container
      .queryAll(node => node.type === 'Text')
      .map(node => node.children.join(''));
    const orderedLabels = [
      'General',
      'Sala general',
      'Proyectos',
      'Entrega',
      'Diseño',
      'Equipo',
      'Coordinación',
    ];
    for (const label of orderedLabels) expect(labels).toContain(label);
    for (let index = 1; index < orderedLabels.length; index += 1) {
      expect(labels.indexOf(orderedLabels[index - 1])).toBeLessThan(
        labels.indexOf(orderedLabels[index]),
      );
    }
    await act(async () => view.unmount());
  });

  it('keeps category order visible until Servers acknowledges and reloads it', async () => {
    let current: ServerDetail = {
      ...detail,
      categories: [
        { id: 'category-1', name: 'Equipo', position: 0 },
        { id: 'category-2', name: 'Proyectos', position: 1 },
      ],
    };
    let acknowledge!: (result: {
      resourceType: 'category';
      resourceId: string;
      categoryId: null;
      position: number;
      orderVersion: string;
    }) => void;
    adapter.open.mockImplementation(async () => current);
    adapter.reorderNavigation.mockImplementation(
      () =>
        new Promise(resolve => {
          acknowledge = resolve;
        }),
    );
    const view = await render();
    await manage(view.container, 'Canales');

    await press(view.container, 'Bajar sección Equipo');
    const before = view.container
      .queryAll(node => node.type === 'Text')
      .map(node => node.children.join(''));
    expect(before.indexOf('Equipo')).toBeLessThan(before.indexOf('Proyectos'));
    expect(findText(view.container, 'Guardando orden…')).toBeDefined();
    expect(adapter.reorderNavigation).toHaveBeenCalledExactlyOnceWith(detail.id, {
      resourceType: 'category',
      resourceId: 'category-1',
      position: 1,
      orderVersion: '1',
    });

    current = {
      ...current,
      orderVersion: '2',
      categories: [
        { id: 'category-2', name: 'Proyectos', position: 0 },
        { id: 'category-1', name: 'Equipo', position: 1 },
      ],
    };
    await act(async () => {
      acknowledge({
        resourceType: 'category',
        resourceId: 'category-1',
        categoryId: null,
        position: 1,
        orderVersion: '2',
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    const after = view.container
      .queryAll(node => node.type === 'Text')
      .map(node => node.children.join(''));
    expect(adapter.open).toHaveBeenCalledTimes(2);
    expect(after.indexOf('Proyectos')).toBeLessThan(after.indexOf('Equipo'));
    await act(async () => view.unmount());
  });

  it('retains category order and exposes an accessible rejected-reorder error', async () => {
    const ordered: ServerDetail = {
      ...detail,
      categories: [
        { id: 'category-1', name: 'Equipo', position: 0 },
        { id: 'category-2', name: 'Proyectos', position: 1 },
      ],
    };
    adapter.open.mockResolvedValue(ordered);
    adapter.reorderNavigation.mockRejectedValue(
      new ServerError(
        'El orden cambió en otro dispositivo. Actualizá la lista antes de intentar de nuevo.',
      ),
    );
    const view = await render();
    await manage(view.container, 'Canales');
    await press(view.container, 'Bajar sección Equipo');

    const error = findText(
      view.container,
      'El orden cambió en otro dispositivo. Actualizá la lista antes de intentar de nuevo.',
    );
    expect(error).toBeDefined();
    expect(error?.props.accessibilityRole).toBe('alert');
    expect(adapter.open).toHaveBeenCalledTimes(1);
    const labels = view.container
      .queryAll(node => node.type === 'Text')
      .map(node => node.children.join(''));
    expect(labels.indexOf('Equipo')).toBeLessThan(labels.indexOf('Proyectos'));
    await act(async () => view.unmount());
  });

  it('creates a category and reloads navigation from Servers', async () => {
    let current = detail;
    adapter.open.mockImplementation(async () => current);
    adapter.createCategory.mockImplementation(async (_serverId, name) => {
      const category = { id: 'category-1', name: name.trim(), position: 0 };
      current = { ...current, categories: [category] };
      return category;
    });
    const view = await render();
    await manage(view.container, 'Canales');
    await press(view.container, 'Crear sección');
    await enterCategoryName(view.container, 'Equipo Creativo');
    await press(view.container, 'Crear sección');
    expect(adapter.createCategory).toHaveBeenCalledExactlyOnceWith(
      detail.id,
      'Equipo Creativo',
    );
    expect(adapter.open).toHaveBeenCalledTimes(2);
    expect(findText(view.container, 'Equipo Creativo')).toBeDefined();
    expect(findText(view.container, 'Categoría Equipo Creativo creada.')).toBeUndefined();
    await act(async () => view.unmount());
  });

  it('moves a channel to a category and back to General with refreshed order revisions', async () => {
    const category = { id: 'category-1', name: 'Equipo', position: 0 };
    let current: ServerDetail = {
      ...detail,
      categories: [category],
    };
    adapter.open.mockImplementation(async () => current);
    adapter.reorderNavigation.mockImplementation(async (_serverId, input) => {
      const previous = current.channels.find(item => item.id === input.resourceId)!;
      if (input.resourceType !== 'channel') {
        throw new Error('Expected a channel ordering command');
      }
      const orderVersion = (BigInt(current.orderVersion) + 1n).toString();
      const moved = {
        id: previous.id,
        name: previous.name,
        kind: previous.kind,
        ...(previous.topic ? { topic: previous.topic } : {}),
        ...(input.categoryId ? { categoryId: input.categoryId } : {}),
        position: input.position,
        version: previous.version + 1,
      };
      current = { ...current, orderVersion, channels: [moved] };
      return {
        resourceType: 'channel',
        resourceId: moved.id,
        categoryId: input.categoryId,
        position: input.position,
        orderVersion,
      };
    });
    const view = await render();
    await manage(view.container, 'Canales');
    await press(view.container, 'Mover canal general');
    await act(async () =>
      view.container
        .queryAll(
          node =>
            node.type === 'TextInput' &&
            node.props.accessibilityLabel === 'Mover a una sección',
        )[0]
        .props.onFocus(),
    );
    await press(view.container, 'Equipo');
    expect(adapter.reorderNavigation).toHaveBeenLastCalledWith(detail.id, {
      resourceType: 'channel',
      resourceId: channel.id,
      categoryId: category.id,
      position: 0,
      orderVersion: '1',
    });
    expect(adapter.open).toHaveBeenCalledTimes(2);
    expect(
      findText(findText(view.container, category.name)!.parent!.parent!, 'general'),
    ).toBeDefined();

    await press(view.container, 'Mover canal general');
    await act(async () =>
      view.container
        .queryAll(
          node =>
            node.type === 'TextInput' &&
            node.props.accessibilityLabel === 'Mover a una sección',
        )[0]
        .props.onFocus(),
    );
    await press(view.container, 'General');
    expect(adapter.reorderNavigation).toHaveBeenLastCalledWith(detail.id, {
      resourceType: 'channel',
      resourceId: channel.id,
      categoryId: null,
      position: 0,
      orderVersion: '2',
    });
    expect(adapter.open).toHaveBeenCalledTimes(3);
    expect(
      findText(findText(view.container, 'General')!.parent!.parent!, 'general'),
    ).toBeDefined();
    await act(async () => view.unmount());
  });

  it('requires the exact name, then removes the channel after one acknowledged request', async () => {
    let finish!: () => void;
    adapter.deleteChannel.mockImplementation(
      () =>
        new Promise<void>(resolve => {
          finish = resolve;
        }),
    );
    const view = await render();
    await press(view.container, 'Eliminar canal general');
    expect(view.container.queryAll(node => node.type === 'Modal')).toHaveLength(0);
    expect(button(view.container, 'Eliminar canal').props.disabled).toBe(true);
    expect(adapter.deleteChannel).not.toHaveBeenCalled();
    await enterName(view.container, 'general');
    await press(view.container, 'Eliminar canal');
    expect(adapter.deleteChannel).toHaveBeenCalledExactlyOnceWith(
      detail.id,
      channel.id,
      channel.name,
    );
    expect(button(view.container, 'Eliminando canal…').props.disabled).toBe(true);
    await act(async () => finish());
    expect(findText(view.container, 'general')).toBeUndefined();
    expect(
      findText(view.container, 'Canal general retirado. Su historial se está borrando.'),
    ).toBeUndefined();
    expect(findText(view.container, 'Community')).toBeDefined();
    expect(adapter.open).toHaveBeenCalledTimes(2);
    await act(async () => view.unmount());
  });

  it('keeps the channel after cancellation or a rejected request', async () => {
    adapter.deleteChannel.mockRejectedValue(
      new ServerError('Ya no tenés permiso para eliminar canales acá.'),
    );
    const view = await render();
    await press(view.container, 'Eliminar canal general');
    await press(view.container, 'Cancelar');
    expect(adapter.deleteChannel).not.toHaveBeenCalled();
    await press(view.container, 'Eliminar canal general');
    await enterName(view.container, 'general');
    await press(view.container, 'Eliminar canal');
    expect(
      findText(view.container, 'Ya no tenés permiso para eliminar canales acá.'),
    ).toBeDefined();
    expect(findText(view.container, 'general')).toBeDefined();
    await act(async () => view.unmount());
  });

  it('refreshes an uncertain result without repeating DELETE', async () => {
    adapter.deleteChannel.mockRejectedValue(
      new ServerError(
        'La solicitud tardó demasiado. Actualizá los canales antes de intentar de nuevo.',
      ),
    );
    const view = await render();
    await press(view.container, 'Eliminar canal general');
    await enterName(view.container, 'general');
    await press(view.container, 'Eliminar canal');
    adapter.open.mockResolvedValue({ ...detail, channels: [] });
    await press(view.container, 'Actualizar canales');
    expect(adapter.deleteChannel).toHaveBeenCalledTimes(1);
    expect(findText(view.container, 'general')).toBeUndefined();
    expect(view.container.queryAll(node => node.type === 'Modal')).toHaveLength(0);
    await act(async () => view.unmount());
  });

  it('closes a pending confirmation when fresh navigation removes permission', async () => {
    const view = await render();
    await press(view.container, 'Eliminar canal general');
    adapter.open.mockResolvedValue({ ...detail, canDeleteChannels: false });
    await act(async () => navigationState.last?.retry());
    expect(view.container.queryAll(node => node.type === 'Modal')).toHaveLength(0);
    expect(
      view.container.queryAll(
        node =>
          node.type === 'Pressable' &&
          node.props.accessibilityLabel === 'Eliminar canal general',
      ),
    ).toHaveLength(0);
    expect(adapter.deleteChannel).not.toHaveBeenCalled();
    await act(async () => view.unmount());
  });

  it('edits a channel and refreshes server details', async () => {
    const view = await render();
    await press(view.container, 'Editar canal general');
    expect(findText(view.container, 'Editar canal')).toBeDefined();
    await press(view.container, 'Cancelar');
    expect(findText(view.container, 'Editar canal')).toBeUndefined();
    expect(adapter.updateChannel).not.toHaveBeenCalled();

    await press(view.container, 'Editar canal general');
    await enterEditField(view.container, 'Nombre del canal', 'anuncios');
    await enterEditField(view.container, 'Tema del canal', 'Nuevos avisos');
    const updatedChannel = {
      ...channel,
      name: 'anuncios',
      topic: 'Nuevos avisos',
      version: 2,
    };
    adapter.updateChannel.mockResolvedValue(updatedChannel);
    adapter.open.mockResolvedValue({ ...detail, channels: [updatedChannel] });
    await press(view.container, 'Guardar cambios');
    expect(adapter.updateChannel).toHaveBeenCalledWith('server-1', 'channel-1', {
      name: 'anuncios',
      topic: 'Nuevos avisos',
      version: 1,
    });
    expect(findText(view.container, 'anuncios')).toBeDefined();
    await act(async () => view.unmount());
  });
});

describe('Android default role inside the expanded role', () => {
  it('offers a versioned default-role choice without channel management authority', async () => {
    adapter.open.mockResolvedValue({ ...detail, canDeleteChannels: false });
    rolesAdapter.list.mockResolvedValue({
      roles: [{ ...role, serverId: detail.id }],
      nextCursor: null,
    });
    rolesAdapter.selectDefault.mockResolvedValue({
      ...role,
      serverId: detail.id,
      isDefault: true,
    });
    const view = createRoot({ textComponentTypes: ['Text'] });
    await act(async () =>
      view.render(<ServerDetails id={detail.id} back={vi.fn()} openChannel={vi.fn()} />),
    );
    await manage(view.container, 'Roles y permisos');
    await press(view.container, role.name);
    await press(view.container, 'Establecer como predeterminado');
    expect(rolesAdapter.selectDefault).toHaveBeenCalledTimes(1);
    expect(rolesAdapter.list).toHaveBeenCalledTimes(2);
    await act(async () => view.unmount());
  });
});
